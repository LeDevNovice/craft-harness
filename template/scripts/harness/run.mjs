// Unattended runner: plan lines one at a time, each in a fresh agent session inside the sandbox, judged
// afterwards from git and the plan, never from what the session says (ADR-0020).
//   node scripts/harness/run.mjs [--max-lines N] [--harness claude-code|codex|gemini-cli] [--dry-run]
// Runs on the host, never from an agent session (the agent hook refuses it). Sessions and checks run
// through harness.config.json › runner.exec, the sandbox's exec prefix. Works on a branch of its own,
// run/<run-id>, and never pushes. Exit 0: the run stopped where it should. 1: a session failed.
// 2: a precondition does not hold, nothing ran.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DONE,
  HUMAN_VARIABLES,
  appendEvent,
  config,
  detectActor,
  git,
  isTestFile,
  lines,
  matchesAny,
  readPlanAt,
  readyLines,
  repoRoot,
} from "./lib.mjs";
import { ADAPTERS, exitMeaning, gaugeUsable } from "./runner-adapters.mjs";

const USAGE =
  "node scripts/harness/run.mjs [--max-lines N] [--harness claude-code|codex|gemini-cli] [--dry-run]";
const root = repoRoot();
const { runner, commands, progressDir, plan: planPath } = config();
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const maxLines = Number(option("--max-lines") ?? runner.maxLines);
if (!Number.isInteger(maxLines) || maxLines < 1) usage("a line cap is required: a whole number of 1 or more");
const harness = option("--harness") ?? runner.harness;
// runner.command: a harness command of your own, the prompt appended; --harness picks a built-in one.
const custom = Boolean(runner.command) && option("--harness") === undefined;
const adapter = custom
  ? {
      command: (prompt) => [...runner.command, prompt],
      parse: ADAPTERS[runner.parser]?.parse ?? (() => ADAPTERS["claude-code"].parse("")),
    }
  : ADAPTERS[harness];
if (!adapter) usage(`unknown harness "${harness}": ${Object.keys(ADAPTERS).join(", ")}`);
const name = custom ? (harness ?? "custom") : harness;

// Every child gets the host environment minus the human variables: no gate is lifted for a session.
const env = { ...process.env };
for (const variable of HUMAN_VARIABLES) delete env[variable];
const sessionMs = runner.sessionMinutes * 60_000;

const STOPS = {
  blocked: (r) => `${r.line} is blocked`,
  "staged-high-risk": (r) => `${r.line} is high-risk and staged: the human applies it`,
  quota: () => "usage limit reached (no waiting for a reset)",
  failed: (r) => `${r.line} failed`,
};

// ---------- preconditions ----------

const checks = preconditions();
const failed = checks.filter((c) => !c.ok);
if (dryRun || failed.length) {
  console.log("== Preconditions ==");
  for (const c of checks)
    console.log(`${c.ok ? "✔" : c.ok === null ? "·" : "✖"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
}
if (dryRun) {
  console.log(`\n== Would run (harness ${name}, at most ${maxLines} line${maxLines > 1 ? "s" : ""}) ==`);
  const all = lines(readPlanAt("HEAD") ?? { milestones: [] });
  let shown = 0;
  let stop;
  for (;;) {
    const step = nextStep(all);
    if (step.stop) {
      stop = step.stop;
      break;
    }
    if (shown === maxLines) {
      stop = `line cap (${maxLines}); next would be ${step.line.id}`;
      break;
    }
    console.log(
      `${step.line.id} — ${step.line.message}${step.line.risk === "high" ? " (risk: high: will stop staged)" : ""}`,
    );
    shown++;
    if (step.line.risk === "high") {
      stop = `high-risk line ${step.line.id}: the human applies it`;
      break;
    }
    step.line.status = "done";
  }
  if (!shown) console.log("(none)");
  console.log(`then stop: ${stop}`);
  process.exit(failed.length ? 2 : 0);
}
if (failed.length) {
  console.error(
    `\n✖ The run did not start: ${failed.length} precondition${failed.length > 1 ? "s" : ""} failed.`,
  );
  process.exit(2);
}

// ---------- the run ----------

const runId = new Date().toISOString().slice(0, 16).replace(":", "-");
const origin =
  git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true }) ?? git(["rev-parse", "HEAD"]);
let branch = `${runner.branchPrefix}${runId}`;
for (let n = 2; git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }); n++)
  branch = `${runner.branchPrefix}${runId}-${n}`;
git(["switch", "-q", "-c", branch]);
console.log(
  `run ${runId} on branch ${branch} (from ${origin}), harness ${name}, at most ${maxLines} line(s)\n`,
);

const results = [];
let gauge = null;
let stop = null;
while (!stop) {
  const step = nextStep(lines(readPlanAt("HEAD")));
  if (step.stop) {
    stop = step.stop;
    break;
  }
  if (results.length === maxLines) {
    stop = `line cap (${maxLines}); next is ${step.line.id}`;
    break;
  }
  if (gaugeUsable(gauge) && gauge.sevenDay >= 1 - runner.weeklyReserve) {
    stop = `weekly reserve: the plan's 7-day usage is at ${Math.round(gauge.sevenDay * 100)}%, ${Math.round(runner.weeklyReserve * 100)}% is kept for you`;
    break;
  }
  const result = runLine(step.line);
  results.push(result);
  gauge = result.summary.gauge ?? gauge;
  appendEvent({
    event: "session",
    run: runId,
    line: result.line,
    harness: name,
    model: result.summary.model,
    outcome: result.outcome,
    reasons: result.reasons.map((r) => r.code),
    durationMs: result.summary.durationMs ?? result.wallMs,
    turns: result.summary.turns,
    tokens: result.summary.tokens,
    costUsdEstimate: result.summary.costUsdEstimate,
    quota: result.summary.gauge
      ? { fiveHour: result.summary.gauge.fiveHour, sevenDay: result.summary.gauge.sevenDay }
      : null,
    tier: result.tier,
    mutationScore: result.mutationScore,
    session: result.summary.sessionId,
  });
  console.log(
    `${mark(result.outcome)} ${result.line} → ${result.outcome}${result.reasons.length ? `: ${result.reasons.map((r) => r.text).join("; ")}` : ""}`,
  );
  if (result.outcome !== "done") stop = STOPS[result.outcome](result);
}

const done = results.filter((r) => r.outcome === "done").length;
if (!results.length) {
  // Nothing ran: leave no empty branch behind.
  git(["switch", "-q", origin]);
  git(["branch", "-q", "-D", branch]);
  branch = null;
}
appendEvent({ event: "run", run: runId, stop, lines: results.length, done, branch, harness: name });
report();
process.exit(results.some((r) => r.outcome === "failed") ? 1 : 0);

// ---------- one line ----------

function runLine(line) {
  const before = git(["rev-parse", "HEAD"]);
  const beforePlan = readPlanAt("HEAD");
  console.log(`▶ ${line.id} — ${line.message}`);
  const started = Date.now();
  const command = [
    "node",
    "scripts/harness/watchdog.mjs",
    String(runner.sessionMinutes * 60),
    "--",
    ...adapter.command(prompt(line), { maxTurns: runner.maxTurns }),
  ];
  // The watchdog inside the sandbox stops the session; this outer limit only covers a stuck prefix.
  const session = inSandbox(command, sessionMs + 3 * 60_000);
  const wallMs = Date.now() - started;
  const summary = adapter.parse(session.stdout);
  const result = { line: line.id, before, summary, wallMs, tier: null, mutationScore: null, reasons: [] };
  judge(result, line, beforePlan, session);
  if (result.outcome === "failed" && !summary.result && session.stderr.trim())
    console.log(`  last output: ${session.stderr.trim().split("\n").slice(-3).join(" / ").slice(0, 300)}`);
  return result;
}

/** The outcome of a session, from git, the plan and a re-run of the checks; never from its messages. */
function judge(result, line, beforePlan, session) {
  const { before } = result;
  const after = git(["rev-parse", "HEAD"]);
  const commits = after === before ? [] : git(["rev-list", "--reverse", `${before}..${after}`]).split("\n");
  const planAfter = readPlanAt("HEAD");
  const lineAfter = lines(planAfter).find((l) => l.id === line.id);
  const porcelain = git(["status", "--porcelain", "--untracked-files=all"]);
  const others = otherLinesChanged(beforePlan, planAfter, line.id);
  const trailers = commits.map((sha) => trailerOf(sha));
  const wrongTrailers = trailers.filter((t) => t !== line.id && t !== `${line.id}a`);
  const note = `${progressDir}/${line.id}.md`;
  const fail = (code, text) => result.reasons.push({ code, text });

  // done: committed, finished, explained, and green on a clean checkout of the commit
  if (lineAfter?.status === "done") {
    if (!commits.length) fail("no-commit", "the line is done but nothing was committed");
    if (wrongTrailers.length)
      fail("wrong-line", `commits for another line (${[...new Set(wrongTrailers)].join(", ")})`);
    if (commits.length && trailers.at(-1) !== line.id)
      fail("last-commit", `the last commit is not "Plan: ${line.id}"`);
    if (git(["cat-file", "-e", `HEAD:${note}`], { allowFail: true }) === null)
      fail("no-progress-note", `${note} is not committed`);
    if (porcelain) fail("dirty-tree", "uncommitted changes left behind");
    if (others.length) fail("other-lines", `other lines changed status: ${others.join(", ")}`);
    if (!result.reasons.length) {
      recheck(result, before, after);
      result.tier = tierOf(["--range", `${before}..${after}`]);
    }
    result.outcome = result.reasons.length ? "failed" : "done";
    return;
  }
  // blocked: the agent stopped, said why, and left nothing behind
  if (
    lineAfter?.status === "blocked" &&
    lineAfter.notes &&
    !porcelain &&
    !others.length &&
    !wrongTrailers.length
  ) {
    result.outcome = "blocked";
    result.reasons.push({ code: "blocked", text: lineAfter.notes.slice(0, 200) });
    return;
  }
  // staged-high-risk: the change waits in the index for the human, with its progress note
  const entries = porcelain ? porcelain.split("\n") : [];
  const onlyStaged = entries.length && entries.every((e) => e[0] !== " " && e[0] !== "?" && e[1] === " ");
  if (onlyStaged && !wrongTrailers.length) {
    const tier = tierOf(["--staged"]);
    const noted = git(["cat-file", "-e", `:${note}`], { allowFail: true }) !== null;
    if (tier === "high" && noted) {
      result.tier = tier;
      result.outcome = "staged-high-risk";
      return;
    }
  }
  if (result.summary.limited) {
    result.outcome = "quota";
    fail("quota", "the harness stopped on a usage limit");
    return;
  }
  result.outcome = "failed";
  const meaning = session.code === null ? "timeout" : exitMeaning(harness, session.code);
  if (meaning === "timeout") fail("timeout", `no end within ${runner.sessionMinutes} minutes`);
  if (meaning === "turn-limit" || result.summary.turnLimit) fail("max-turns", "turn limit reached");
  if (result.summary.error && !result.summary.turnLimit)
    fail("harness-error", `the harness reported ${result.summary.error}`);
  if (!result.summary.result && meaning !== "timeout")
    fail("no-result", `the harness exited ${session.code} without a result`);
  fail("line-status", `${line.id} is "${lineAfter?.status ?? "missing"}" at HEAD`);
  if (porcelain) fail("dirty-tree", "uncommitted changes");
  if (wrongTrailers.length)
    fail("wrong-line", `commits for another line (${[...new Set(wrongTrailers)].join(", ")})`);
  if (others.length) fail("other-lines", `other lines changed status: ${others.join(", ")}`);
}

/**
 * Runs the project check (and mutation testing when the line changed code in its scope) on a clean
 * checkout of HEAD, outside the workspace: it judges the commit, not files left beside it.
 */
function recheck(result, before, after) {
  if (!commands.check) return;
  const changed = git(["diff", "--name-only", before, after]).split("\n").filter(Boolean);
  const mutate =
    commands.mutate && changed.some((path) => matchesAny(path, runner.mutatePaths) && !isTestFile(path));
  const script = [
    "set -e",
    'dir=$(mktemp -d "${TMPDIR:-/tmp}/harness-recheck.XXXXXX")',
    "trap 'git worktree remove --force \"$dir\" >/dev/null 2>&1 || true' EXIT",
    'git worktree add --detach --quiet "$dir" HEAD',
    'cd "$dir"',
    ...(runner.prepare ? [runner.prepare] : []),
    commands.check,
    ...(mutate ? ['echo "::harness-mutate::"', commands.mutate] : []),
  ].join("\n");
  const run = inSandbox(["sh", "-c", script], sessionMs);
  const output = `${run.stdout}\n${run.stderr}`;
  if (mutate) {
    const scores = [
      ...output
        .split("::harness-mutate::")
        .at(-1)
        .matchAll(/mutation score(?: of)?\s*:?\s*(\d+(?:\.\d+)?)/gi),
    ];
    if (scores.length) result.mutationScore = Number(scores.at(-1)[1]);
  }
  if (run.code !== 0) {
    const where = mutate && output.includes("::harness-mutate::") ? "mutation testing" : "the project check";
    result.reasons.push({ code: "recheck", text: `${where} fails on a clean checkout of the commit` });
  }
}

// ---------- helpers ----------

function prompt(line) {
  // Fixed text and human-owned plan fields only (plan-check: the agent cannot edit id or message).
  return [
    "You are running unattended: nobody can answer a question during this session.",
    `Follow AGENTS.md. Apply skill start-session, then skill implement-line for plan line ${line.id} only (${line.message}).`,
    `When a stop condition of AGENTS.md occurs, or anything needs a human: set ${line.id} to "blocked" with the reason in its notes, write its progress note, commit both (docs: header, trailer "Plan: ${line.id}"), and end the session.`,
    "When the change is high-risk, leave it staged with its progress note, as implement-line says, and end the session.",
    "Never start another line. Never run scripts/harness/run.mjs.",
  ].join("\n");
}

function nextStep(all) {
  const ready = readyLines(all);
  if (!ready.length)
    return {
      stop: all.every((l) => DONE.has(l.status))
        ? "plan complete"
        : "no line is ready (blocked or waiting on one)",
    };
  const line = ready[0];
  if (line.humanGate) return { stop: `human checkpoint ${line.humanGate} (${line.id})` };
  return { line };
}

function preconditions() {
  const list = [];
  const add = (name, ok, detail = "") => list.push({ name, ok, detail });
  const actor = detectActor(process.env);
  add(
    "started by a human, not from an agent session",
    actor === "unknown",
    actor === "unknown" ? "" : `this is a ${actor} session`,
  );
  const vars = HUMAN_VARIABLES.filter((v) => process.env[v] !== undefined);
  add("no HARNESS_* variable set", !vars.length, vars.join(", "));
  const dirty = git(["status", "--porcelain"], { allowFail: true });
  add("working tree clean", dirty === "", dirty ? "commit or stash first" : "");
  const plan = readPlanAt("HEAD");
  const open = plan ? lines(plan).filter((l) => l.status === "in_progress" || l.status === "blocked") : [];
  add(
    "no line in progress or blocked",
    Boolean(plan) && !open.length,
    plan ? open.map((l) => `${l.id} ${l.status}`).join(", ") : "no plan at HEAD",
  );
  add(`harness ${name} known`, Boolean(adapter));
  const exec = runner.exec ?? [];
  const sandbox = inSandbox(["node", "scripts/harness/sandbox-check.mjs"], 120_000);
  add(
    `sandbox-check passes through ${exec.length ? exec.join(" ") : "(no exec prefix)"}`,
    sandbox.code === 0,
    sandbox.code === 0 ? "" : lastLine(sandbox),
  );
  if (sandbox.code !== 0) {
    add("git hooks active in the sandbox", null, "not checked");
    add("verify.mjs green in the sandbox", null, "not checked");
    return list;
  }
  const hooks = inSandbox(["git", "config", "core.hooksPath"], 60_000);
  add(
    "git hooks active in the sandbox",
    hooks.stdout.trim() === ".githooks",
    hooks.stdout.trim() || "core.hooksPath unset",
  );
  const verify = inSandbox(["node", "scripts/harness/verify.mjs"], sessionMs);
  add("verify.mjs green in the sandbox", verify.code === 0, verify.code === 0 ? "" : lastLine(verify));
  return list;
}

/** Runs a command through the sandbox's exec prefix. code is null when the outer limit killed it. */
function inSandbox(command, timeoutMs) {
  const full = [...(runner.exec ?? []), ...command];
  const r = spawnSync(full[0], full.slice(1), {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    killSignal: "SIGTERM",
    maxBuffer: 512 * 1024 * 1024,
  });
  return {
    code: r.error ? null : r.status,
    stdout: r.stdout ?? "",
    stderr: r.error ? String(r.error.message) : (r.stderr ?? ""),
  };
}

function trailerOf(sha) {
  const body = git(["log", "-1", "--format=%B", sha]);
  return body.match(/^Plan: (\S+)$/m)?.[1] ?? null;
}

function otherLinesChanged(beforePlan, afterPlan, id) {
  const status = new Map(lines(beforePlan).map((l) => [l.id, l.status]));
  return lines(afterPlan)
    .filter((l) => l.id !== id && status.get(l.id) !== l.status)
    .map((l) => `${l.id} ${status.get(l.id) ?? "new"} → ${l.status}`);
}

function tierOf(riskArgs) {
  const r = spawnSync("node", [join(root, "scripts/harness/risk.mjs"), ...riskArgs, "--json"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  try {
    return JSON.parse(r.stdout).tier ?? null;
  } catch {
    return null;
  }
}

function lastLine({ stdout, stderr }) {
  const text = `${stdout}\n${stderr}`
    .trim()
    .split("\n")
    .filter((l) => l.trim());
  const line =
    text.find((l) => l.includes("✖")) ?? text.find((l) => /\bError\b/.test(l)) ?? text.at(-1) ?? "";
  return line
    .replace(/^\[[^\]]*\]\s*/, "")
    .trim()
    .slice(0, 200);
}

function mark(outcome) {
  return { done: "✔", blocked: "■", "staged-high-risk": "■", quota: "■", failed: "✖" }[outcome];
}

function report() {
  console.log(`\n== Run ${runId} ==`);
  for (const r of results) {
    const s = r.summary;
    const figures = [
      `${Math.round((s.durationMs ?? r.wallMs) / 60000)} min`,
      s.turns !== null ? `${s.turns} turns` : null,
      s.tokens ? `${s.tokens.input + s.tokens.cacheRead} in / ${s.tokens.output} out tokens` : null,
      s.costUsdEstimate !== null ? `≈ $${s.costUsdEstimate.toFixed(2)} (estimate)` : null,
      r.tier ? `risk ${r.tier}` : null,
      r.mutationScore !== null
        ? `mutation ${r.mutationScore}`
        : r.outcome === "done" && commands.mutate
          ? "mutation: not run (no change in scope)"
          : null,
    ].filter(Boolean);
    console.log(`${mark(r.outcome)} ${r.line} ${r.outcome} — ${figures.join(" · ")}`);
    if (s.sessionId) console.log(`    session ${s.sessionId}`);
  }
  if (gauge) console.log(`plan usage: 7-day ${pct(gauge.sevenDay)}, 5-hour ${pct(gauge.fiveHour)}`);
  console.log(`\nstopped: ${stop}`);
  const last = results.at(-1);
  console.log("next:");
  if (done)
    console.log(
      `  - review the ${done} line(s) on ${branch} by risk tier, then: git switch ${origin} && git merge --ff-only ${branch}`,
    );
  if (last?.outcome === "staged-high-risk")
    console.log(
      `  - read the staged diff and ${progressDir}/${last.line}.md, then commit it: HARNESS_HUMAN=1 git commit`,
    );
  if (last?.outcome === "blocked")
    console.log(
      `  - read the notes of ${last.line} and its progress note, then unblock it in the plan (HARNESS_PLAN_EDIT=1)`,
    );
  if (last?.outcome === "failed")
    console.log(
      `  - read the session (${last.summary.sessionId ? `resume ${last.summary.sessionId} in the sandbox` : "no session id"}), then reset the branch or finish the line yourself`,
    );
  if (last?.outcome === "quota") console.log("  - wait for the usage window to reset, then run again");
  if (/human checkpoint/.test(stop ?? ""))
    console.log("  - close the milestone (skill close-milestone), then decide the checkpoint");
  if (!results.length) console.log("  - nothing ran, and no branch was kept");
  if (!existsSync(join(root, planPath))) console.log("  - (no plan file)");
}

function pct(x) {
  return x === null || x === undefined ? "unknown" : `${Math.round(x * 100)}%`;
}

function usage(why) {
  console.error(`✖ ${why}\n  ${USAGE}`);
  process.exit(2);
}
