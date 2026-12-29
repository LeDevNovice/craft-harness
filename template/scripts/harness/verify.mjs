// Definition-of-done gate. Run before every commit and show its output; pre-push runs it with --push, CI with --ci.
//   node scripts/harness/verify.mjs [--push | --ci]
// The harness self-tests run with --ci only: the harness is human-owned, so an agent's commit cannot change
// it, and they start hundreds of processes: minutes on a CI runner, hours on some Windows machines.
import { execSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_SKILLS, config, repoRoot, usesClaudeSkills } from "./lib.mjs";

const ci = process.argv.includes("--ci");
const push = process.argv.includes("--push");
const { commands } = config();
const selfTests = ci && existsSync(join(repoRoot(), "scripts/harness/test"));
const steps = [
  ...(selfTests ? [["harness self-tests", 'node --test "scripts/harness/test/*.test.mjs"']] : []),
  ["plan", "node scripts/harness/plan-check.mjs"],
  ["requirements", "node scripts/harness/requirements-check.mjs"],
  ...(ci || push ? [] : [["guard (staged)", "node scripts/harness/guard.mjs"]]),
  ...(commands.check ? [["project check", commands.check]] : []),
];

// Tells the event journal where a refusal came from (pre-push sets its own).
const env = { ...process.env, HARNESS_VIA: process.env.HARNESS_VIA || (ci ? "ci" : "verify") };
const results = [];
// A lost link is silent: Claude Code only finds no skill.
if (usesClaudeSkills(repoRoot())) {
  const ok = statSync(join(repoRoot(), CLAUDE_SKILLS), { throwIfNoEntry: false })?.isDirectory() ?? false;
  if (!ok)
    console.error(
      `✖ ${CLAUDE_SKILLS} does not lead to a folder, so Claude Code finds no skill. The human runs: node scripts/harness/install.mjs, then commits ${CLAUDE_SKILLS} if git shows a change`,
    );
  results.push(["skills link", ok]);
}
for (const [name, command] of steps) {
  console.log(`\n── ${name}: ${command}`);
  try {
    execSync(command, { stdio: "inherit", cwd: repoRoot(), env });
    results.push([name, true]);
  } catch {
    results.push([name, false]);
  }
}

console.log("\n== Definition of done ==");
for (const [name, ok] of results) console.log(`${ok ? "✔" : "✖"} ${name}`);
if (!commands.check) console.log("· no project check configured yet (harness.config.json → commands.check)");
if (results.some(([, ok]) => !ok)) process.exit(1);
