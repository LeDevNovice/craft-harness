// Session bootstrap: where are we, what is next, is the repository green?
//   node scripts/harness/status.mjs [--no-check]
// Its output is the first thing an agent reads (AGENTS.md › Start every session); harness adapters
// also inject it at session start, with --no-check: no project check, and nothing asked of GitHub.
import { execFileSync, execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DONE,
  changedRequirements,
  config,
  git,
  lines,
  onDefaultBranch,
  readPlanWorkingTree,
  readyLines,
  repoRoot,
} from "./lib.mjs";

const root = repoRoot();
const section = (title) => console.log(`\n== ${title} ==`);

section("Repository");
console.log(`directory: ${root}`);
console.log(
  `branch:    ${git(["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }) ?? "(no commit yet)"}`,
);
const dirty = git(["status", "--porcelain"], { allowFail: true });
console.log(dirty ? `uncommitted changes:\n${dirty}` : "working tree clean");
const hooks = git(["config", "core.hooksPath"], { allowFail: true });
console.log(
  `git hooks: ${hooks === ".githooks" ? "active" : "NOT ACTIVE — the human runs: node scripts/harness/install.mjs"}`,
);

section("Last commits");
console.log(git(["log", "--oneline", "-8"], { allowFail: true }) ?? "(none)");

section("Plan");
const all = lines(readPlanWorkingTree());
console.log(`${all.filter((l) => DONE.has(l.status)).length}/${all.length} lines done`);
for (const line of all.filter((l) => l.status === "in_progress" || l.status === "blocked")) {
  console.log(
    `${line.status.toUpperCase()}: ${line.id} — ${line.message}${line.notes ? `\n  notes: ${line.notes}` : ""}`,
  );
}
const ready = readyLines(all);
if (!ready.length && !all.some((l) => !DONE.has(l.status))) console.log("plan complete");
for (const [index, line] of ready.entries()) {
  console.log(
    `${index === 0 ? "next" : "also ready (see lanes.mjs ready)"}: ${line.id}${line.humanGate ? ` — HUMAN CHECKPOINT ${line.humanGate}: stop and report` : ""}`,
  );
  if (index > 0) continue;
  console.log(`  message:      ${line.message}`);
  console.log(`  content:      ${line.content}`);
  console.log(`  verification: ${line.verification}`);
  if (changedRequirements(line).length)
    console.log(
      `  changes:      ${line.changes.join(", ")} — rewrite the tests of the old rule, keep their ids`,
    );
  if (line.touches) console.log(`  touches:      ${line.touches.join(", ")}`);
  if (line.risk === "high")
    console.log("  risk:         high — when the change is ready: stage it, report, the human commits it");
  if (line.notes) console.log(`  notes:        ${line.notes}`);
}
// Specs, plans and checkpoints are committed on the default branch by the human; ordinary lines are not.
const current = all.find((l) => l.status === "in_progress") ?? ready[0];
if (current && !current.humanGate && onDefaultBranch()) {
  const branch = `milestone/${current.milestone.toLowerCase()}`;
  const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true });
  console.log(
    `⚠ DEFAULT BRANCH: ${current.id} would be committed straight to it, before the milestone's checkpoint. Stop before writing code; the human runs: git switch ${exists ? "" : "-c "}${branch}`,
  );
}

section("Last progress notes");
const finished = all.filter((l) => l.status === "done").slice(-3);
let shown = 0;
for (const line of finished) {
  const path = join(root, config().progressDir, `${line.id}.md`);
  if (!existsSync(path)) continue;
  const text = readFileSync(path, "utf8").split("\n").slice(0, 15).join("\n");
  console.log(`--- ${config().progressDir}/${line.id}.md\n${text}`);
  shown++;
}
if (!shown) console.log("(none yet)");

section("Green check");
const check = config().commands.check;
if (process.argv.includes("--no-check")) {
  console.log("skipped (--no-check): run node scripts/harness/verify.mjs before any work");
} else if (!check) {
  console.log("no project check configured — run node scripts/harness/verify.mjs");
} else {
  try {
    execSync(check, { stdio: "inherit", cwd: root });
    console.log("GREEN");
  } catch {
    console.log("RED — making the repository green again is this session's only task.");
    process.exitCode = 1;
  }
}
if (!process.argv.includes("--no-check")) {
  const ci = ciOnGitHub();
  if (ci) console.log(ci);
}

/**
 * What GitHub ran on the current branch, or null when there is nothing to ask (branch not pushed, other
 * host) or no answer (gh missing or signed out, no network). Nothing else tells that CI never started.
 */
function ciOnGitHub() {
  const workflow = "ci.yml";
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true });
  const pushed = git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], {
    allowFail: true,
  });
  const origin = git(["remote", "get-url", "origin"], { allowFail: true }) ?? "";
  const repository = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin)?.[1];
  if (!branch || !pushed || !repository || !existsSync(join(root, ".github/workflows", workflow)))
    return null;

  const ask = (path) => {
    try {
      const options = { cwd: root, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] };
      return JSON.parse(execFileSync("gh", ["api", `repos/${repository}/actions/${path}`], options));
    } catch (error) {
      return { failed: true, notFound: /HTTP 404/.test(error.stderr ?? "") };
    }
  };
  const warning = (what) =>
    `⚠ NO CI RUN: ${what}. Tell the human, who follows docs/harness/README.md › First CI run.`;
  const runs = ask(`workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&per_page=1`);
  // GitHub also answers 404 for a repository this account cannot read: only the list of workflows tells.
  if (runs.notFound && !ask("workflows").failed)
    return warning(`GitHub does not know the workflow ${workflow}`);
  if (runs.total_count === 0) return warning(`${workflow} never ran on ${branch}, which is pushed`);
  const last = runs.workflow_runs?.[0];
  if (!last) return null;
  return `CI, last run on ${branch}: ${last.conclusion ?? last.status} (${last.head_sha.slice(0, 7)})`;
}
