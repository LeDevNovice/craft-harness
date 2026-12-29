// One-time setup, run by the human after generating or cloning the project.
//   node scripts/harness/install.mjs
// Activates the git hooks, checks the Node and pnpm versions and repairs the skills link of the Claude
// Code adapter (symlinks can be lost on Windows checkouts).
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CLAUDE_SKILLS, git, repoRoot, usesClaudeSkills } from "./lib.mjs";

const SKILLS_TARGET = "../.agents/skills";

const root = repoRoot();
const [nodeMajor] = process.versions.node.split(".").map(Number);
if (nodeMajor < 22) {
  console.error(`✖ Node ${process.versions.node}: the harness scripts need Node 22 or later`);
  process.exit(1);
}

if (git(["rev-parse", "--git-dir"], { allowFail: true }) === null) git(["init", "-b", "main"], { cwd: root });
// Writes only what is missing: inside the sandbox .git/config and .githooks are read-only, and pnpm
// install runs this script (prepare) there too.
if (git(["config", "--get", "core.hooksPath"], { allowFail: true, cwd: root }) !== ".githooks")
  git(["config", "core.hooksPath", ".githooks"], { cwd: root });
for (const hook of readdirSync(join(root, ".githooks"))) {
  const path = join(root, ".githooks", hook);
  if ((statSync(path).mode & 0o111) !== 0o111) chmodSync(path, 0o755);
}
console.log("✔ git hooks active (.githooks)");

if (usesClaudeSkills(root)) linkSkills();

const pnpmProblem = checkPnpm();
if (pnpmProblem) {
  console.error(pnpmProblem);
  process.exitCode = 1;
} else {
  console.log(
    "\nNext: node scripts/harness/verify.mjs, then commit the harness as commit 0 (docs/harness/README.md).",
  );
}

function linkSkills() {
  const skills = join(root, CLAUDE_SKILLS);
  const found = lstatSync(skills, { throwIfNoEntry: false });
  // Without symlink support, git checks the link out as a small text file: a lost link, not content.
  if (found && !found.isFile()) return;
  try {
    if (found) rmSync(skills);
    try {
      symlinkSync(SKILLS_TARGET, skills, "dir");
    } catch (error) {
      if (error.code !== "EPERM") throw error;
      // Windows without developer mode: a junction needs no privilege.
      symlinkSync(SKILLS_TARGET, skills, "junction");
      keepLinkInGit();
    }
    console.log(`✔ ${CLAUDE_SKILLS} → .agents/skills`);
  } catch (error) {
    console.log(
      `· could not link ${CLAUDE_SKILLS} (${error.code ?? error.message}): copy .agents/skills there or enable symlinks (Windows: developer mode)`,
    );
  }
}

/** Git reads a junction as a plain folder: "git add -A" would replace the link with a copy of every skill. */
function keepLinkInGit() {
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: root,
    input: SKILLS_TARGET,
    encoding: "utf8",
  }).trim();
  git(["update-index", "--add", "--cacheinfo", `120000,${blob},${CLAUDE_SKILLS}`], { cwd: root });
  git(["update-index", "--skip-worktree", CLAUDE_SKILLS], { cwd: root });
  const exclude = resolve(root, git(["rev-parse", "--git-path", "info/exclude"], { cwd: root }));
  const rule = `/${CLAUDE_SKILLS}/`;
  const rules = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (rules.split(/\r?\n/).includes(rule)) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `${rules && !rules.endsWith("\n") ? "\n" : ""}${rule}\n`);
}

/**
 * The reason to stop when pnpm is too old for this project, or null. Before 10.5 it rejects a
 * pnpm-workspace.yaml without "packages"; from 10.5 on it switches to the version in packageManager.
 */
function checkPnpm() {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return null;
  const wanted = /^pnpm@\d+\.\d+\.\d+/.exec(
    JSON.parse(readFileSync(manifest, "utf8")).packageManager ?? "",
  )?.[0];
  if (!wanted) return null;
  // One string through a shell: on Windows pnpm is a .cmd. The two settings (pnpm 10, then 11 and
  // later) keep it from downloading the version in packageManager just to print its own.
  const r = spawnSync("pnpm --version", {
    cwd: root,
    shell: true,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      npm_config_manage_package_manager_versions: "false",
      pnpm_config_pm_on_fail: "ignore",
    },
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  const version = /^(\d+)\.(\d+)\.\d+\S*$/m.exec(out);
  const install = `npm install -g ${wanted}`;
  const [major, minor] = version ? version.slice(1).map(Number) : [];
  if (version ? major < 10 || (major === 10 && minor < 5) : /packages field missing/.test(out))
    return `✖ ${version ? `pnpm ${version[0]}` : "this pnpm"} is too old: the project needs pnpm 10.5 or later. Run: ${install}`;
  if (!version)
    console.log(
      `· could not read the pnpm version (${out.split("\n")[0] || r.error?.code}). To install it: ${install}`,
    );
  return null;
}
