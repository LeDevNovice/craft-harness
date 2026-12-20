// Summary of the event journal: gate refusals and human overrides, per rule (docs/harness/events.md).
//   node scripts/harness/events.mjs [--since <YYYY-MM-DD>] [--runs] [--json]
// --runs: the unattended runs instead (run.mjs, ADR-0020): one line per session, its outcome and usage.
// Read by the human and by skill audit-harness, never by the implementing agent: it measures the
// harness, not the agent.
import { existsSync, readFileSync } from "node:fs";
import { config, fail, journalPath } from "./lib.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const showRuns = args.includes("--runs");
const sinceIndex = args.indexOf("--since");
const since = sinceIndex >= 0 ? args[sinceIndex + 1] : null;
if (sinceIndex >= 0 && !/^\d{4}-\d{2}-\d{2}/.test(since ?? ""))
  fail("usage", ["node scripts/harness/events.mjs [--since <YYYY-MM-DD>] [--runs] [--json]"]);

const path = journalPath();
if (!path) fail("not a git repository", ["the journal lives in the git directory"]);
const raw = existsSync(path) ? readFileSync(path, "utf8") : "";

let unreadable = 0;
const events = [];
const runnerEvents = [];
for (const text of raw.split("\n")) {
  if (!text.trim()) continue;
  try {
    const event = JSON.parse(text);
    if (typeof event.ts !== "string") throw new Error("not an event");
    if (event.event === "session" || event.event === "run") {
      if (!since || event.ts >= since) runnerEvents.push(event);
      continue;
    }
    if (!Array.isArray(event.problems)) throw new Error("not an event");
    if (!since || event.ts >= since) events.push(event);
  } catch {
    unreadable++;
  }
}

if (showRuns) {
  const runs = new Map();
  for (const e of runnerEvents) {
    const run = runs.get(e.run) ?? { run: e.run, sessions: [], end: null };
    if (e.event === "session") run.sessions.push(e);
    else run.end = e;
    runs.set(e.run, run);
  }
  if (json) {
    console.log(JSON.stringify({ journal: path, runs: [...runs.values()] }, null, 2));
    process.exit(0);
  }
  if (!runs.size) console.log("no unattended run recorded yet");
  for (const { run, sessions, end } of runs.values()) {
    console.log(
      `run ${run}${end ? ` · ${end.branch} · ${end.done ?? "?"}/${end.lines} done · stopped: ${end.stop}` : " · (no end recorded)"}`,
    );
    for (const s of sessions) {
      const tokens = s.tokens
        ? `${s.tokens.input + (s.tokens.cacheRead ?? 0)} in / ${s.tokens.output} out`
        : "tokens unknown";
      const figures = [
        `${Math.round((s.durationMs ?? 0) / 60000)} min`,
        s.turns !== null && s.turns !== undefined ? `${s.turns} turns` : null,
        tokens,
        typeof s.costUsdEstimate === "number" ? `≈ $${s.costUsdEstimate.toFixed(2)}` : null,
        s.tier ? `risk ${s.tier}` : null,
        typeof s.mutationScore === "number" ? `mutation ${s.mutationScore}` : null,
        s.quota?.sevenDay !== undefined && s.quota?.sevenDay !== null
          ? `7-day ${Math.round(s.quota.sevenDay * 100)}%`
          : null,
      ].filter(Boolean);
      console.log(
        `  ${s.line} ${s.outcome}${s.reasons?.length ? ` (${s.reasons.join(", ")})` : ""} — ${figures.join(" · ")}`,
      );
    }
  }
  process.exit(0);
}

const rules = new Map();
const actors = new Map();
const sessions = new Set();
const fromVerify = new Set(["verify", "ci"]);
for (const event of events) {
  actors.set(event.actor ?? "unknown", (actors.get(event.actor ?? "unknown") ?? 0) + 1);
  if (event.session) sessions.add(event.session);
  // A run counts once per rule, however many files it refused for that rule.
  for (const rule of new Set(event.problems.map((p) => p.rule))) {
    const row = rules.get(rule) ?? { rule, refusals: 0, inVerify: 0, overrides: 0, lines: new Set() };
    if (event.event === "override") row.overrides++;
    else {
      row.refusals++;
      if (fromVerify.has(event.via)) row.inVerify++;
    }
    if (event.line) row.lines.add(event.line);
    rules.set(rule, row);
  }
}
const rows = [...rules.values()].sort((a, b) => b.refusals - a.refusals || a.rule.localeCompare(b.rule));
// With the agent hook in place an agent never sets a human variable: each of these is a breach to check.
const agentOverrides = events.filter((e) => e.event === "override" && e.actor && e.actor !== "unknown");
const first = events[0]?.ts ?? null;

if (json) {
  console.log(
    JSON.stringify(
      {
        journal: path,
        enabled: config().events.enabled !== false,
        since: since ?? first,
        events: events.length,
        unreadable,
        rules: rows.map((r) => ({ ...r, lines: [...r.lines].sort() })),
        actors: Object.fromEntries(actors),
        sessions: sessions.size,
        agentOverrides: agentOverrides.map(({ ts, gate, problems, line, actor, session }) => ({
          ts,
          gate,
          rules: [...new Set(problems.map((p) => p.rule))],
          line,
          actor,
          session,
        })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (config().events.enabled === false)
  console.log("· recording is off (harness.config.json → events.enabled)");
if (!events.length) {
  console.log(raw ? "no event in this period" : `no event recorded yet (${path})`);
} else {
  const width = Math.max(24, ...rows.map((r) => r.rule.length + 2));
  console.log(`${"rule".padEnd(width)}refusals  in verify  overrides  lines`);
  for (const r of rows) {
    const atCommit = r.refusals - r.inVerify;
    // An override that no refusal preceded is usually the human's own edit, not friction.
    const note = atCommit > 0 && r.overrides >= atCommit ? "  ← overridden as often as refused" : "";
    console.log(
      `${r.rule.padEnd(width)}${String(r.refusals).padStart(8)}  ${String(r.inVerify).padStart(9)}  ${String(r.overrides).padStart(9)}  ${[...r.lines].sort().join(", ") || "—"}${note}`,
    );
  }
  const actorList = [...actors].map(([name, count]) => `${name} ${count}`).join(", ");
  console.log(`actors: ${actorList} · sessions: ${sessions.size} · since ${(since ?? first).slice(0, 10)}`);
}
if (agentOverrides.length) {
  console.log(
    "\noverrides recorded with an agent as actor (the agent hook should prevent them; check each):",
  );
  for (const e of agentOverrides)
    console.log(
      `  ${e.ts}  ${e.gate}  ${[...new Set(e.problems.map((p) => p.rule))].join(", ")}  ${e.line ?? "—"}  ${e.actor}`,
    );
}
if (unreadable) console.log(`\n· skipped ${unreadable} unreadable line(s)`);
