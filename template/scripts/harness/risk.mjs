// Risk tier of a change: who reviews it (ADR-0018). Deterministic, from harness.config.json › review.
//   node scripts/harness/risk.mjs [--staged]                 the staged change (default)
//   node scripts/harness/risk.mjs --range <a>..<b>           a range of commits, as one change
//   node scripts/harness/risk.mjs --range <a>..<b> --per-commit   each commit (close-milestone's review map)
//   … --json                                                 machine-readable
// high: the human applies it (the guard refuses the agent's commit). normal: the fresh reviewer, then
// the human at the checkpoint. low: every file in review.lowPaths; the human samples one at the
// checkpoint. Ties go up: the highest reason wins.
import { fail, git, lines, readPlanAt, riskReasons, stagedWorkedLines } from "./lib.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const perCommit = args.includes("--per-commit");
const rangeIndex = args.indexOf("--range");
const range = rangeIndex >= 0 ? args[rangeIndex + 1] : null;
if (rangeIndex >= 0 && !/^[^.\s]+\.\.[^.\s]+$/.test(range ?? ""))
  fail("usage", ["node scripts/harness/risk.mjs [--staged | --range <a>..<b> [--per-commit]] [--json]"]);
if (perCommit && !range) fail("usage", ["--per-commit needs --range <a>..<b>"]);

if (!range) {
  const hasHead = git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true }) !== null;
  const result = hasHead
    ? riskReasons({ from: "HEAD", to: ":", worked: stagedWorkedLines() })
    : { tier: "normal", reasons: [], files: [], size: 0 };
  report(result, "staged change");
} else if (!perCommit) {
  const [from, to] = range.split("..");
  report(riskReasons({ from, to, worked: linesNamedIn(range, to) }), range);
} else {
  const [, to] = range.split("..");
  const commits = git(["rev-list", "--reverse", "--no-merges", range], { allowFail: true });
  const rows = (commits ? commits.split("\n") : []).map((sha) => {
    const { tier, reasons, size } = riskReasons({
      from: `${sha}^`,
      to: sha,
      worked: linesNamedIn(`${sha}^..${sha}`, to),
    });
    const subject = git(["log", "-1", "--format=%s", sha]);
    const line = trailersIn(`${sha}^..${sha}`)[0] ?? null;
    return { commit: sha.slice(0, 7), line, tier, size, subject, reasons: reasons.map((r) => r.text) };
  });
  if (json) console.log(JSON.stringify(rows, null, 2));
  else
    for (const row of rows) {
      console.log(
        `${row.tier.padEnd(6)} ${row.commit}  ${String(row.size).padStart(5)} lines  ${row.line ?? "—"}  ${row.subject}`,
      );
      for (const reason of row.reasons) console.log(`         - ${reason}`);
    }
}

function report({ tier, reasons, files, size }, what) {
  if (json) {
    const kept = reasons.map(({ kind, text, path }) => (path ? { kind, text, path } : { kind, text }));
    console.log(JSON.stringify({ tier, reasons: kept, files, size }, null, 2));
    return;
  }
  console.log(`risk: ${tier} — ${what}, ${files.length} file(s), ${size} counted changed lines`);
  for (const reason of reasons) console.log(`  - ${reason.text}`);
  const who = {
    high: "the human reviews and applies it: stage it, write the progress note, stop (AGENTS.md › Stop conditions)",
    normal: "the fresh-context reviewer now, the human at the checkpoint",
    low: "the fresh-context reviewer now; the human may sample it at the checkpoint",
  }[tier];
  console.log(`  → ${who}`);
}

/** `Plan:` trailers of a range, without the refactor suffix. */
function trailersIn(commits) {
  const out = git(["log", "--format=%(trailers:key=Plan,valueonly,separator=%x2C)", commits], {
    allowFail: true,
  });
  return [
    ...new Set(
      (out ?? "")
        .split(/[\n,]/)
        .map((t) => t.trim().replace(/a$/, ""))
        .filter(Boolean),
    ),
  ];
}

/** Plan lines (as the plan stands at `ref`) that the commits of a range name in their trailers. */
function linesNamedIn(commits, ref) {
  const ids = new Set(trailersIn(commits));
  const plan = readPlanAt(ref);
  return plan ? lines(plan).filter((l) => ids.has(l.id)) : [];
}
