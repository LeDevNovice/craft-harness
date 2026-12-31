// End-to-end test of the template: generate each variant with Copier, install it, run its full gate
// (harness self-tests included), make commit 0, then play one agent cycle and check that the gates
// accept the honest path and refuse the shortcuts.
//   node scripts/test-template.mjs [--keep]
// Needs: git, Node ≥ 22, uv (uvx copier), pnpm for the TypeScript variants. Run from a clean, committed checkout.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const template = resolve(import.meta.dirname, "..");
const keep = process.argv.includes("--keep");
const variants = [
  { name: "typescript-default", data: { project_name: "Demo App", owner: "octocat" } },
  { name: "typescript-all-harnesses", data: { project_name: "All Harnesses", owner: "octocat", harnesses: ["claude-code", "codex", "deepseek-harness", "cursor", "copilot", "gemini-cli"] } },
  { name: "agnostic-codex-copilot", data: { project_name: "Py Service", owner: "octocat", profile: "none", harnesses: ["codex", "copilot", "gemini-cli", "deepseek-harness"], requirement_prefix: "RG", plan_prefix: "J", sandbox: "none" } },
];

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("HARNESS_")));
Object.assign(env, { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" });

let failures = 0;
for (const variant of variants) {
  const dir = join(mkdtempSync(join(tmpdir(), "craft-harness-")), variant.name);
  console.log(`\n=== ${variant.name} → ${dir}`);
  try {
    runVariant(variant, dir);
    console.log(`✔ ${variant.name}`);
  } catch (error) {
    failures++;
    console.error(`✖ ${variant.name}: ${error.message}`);
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}
if (failures) process.exit(1);
console.log("\n✔ every variant generated, verified and played through one agent cycle");

function runVariant({ data }, dir) {
  const args = ["copier", "copy", "--defaults", "--vcs-ref", "HEAD"];
  for (const [key, value] of Object.entries(data)) args.push("-d", `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
  must("uvx", [...args, template, dir], template);
  const ts = (data.profile ?? "typescript") === "typescript";
  const plan = data.plan_prefix ?? "M";
  const req = data.requirement_prefix ?? "REQ";
  const harnesses = data.harnesses ?? ["claude-code", "codex"];
  const claudeHooks = harnesses.includes("claude-code") || harnesses.includes("cursor");
  if (existsSync(join(dir, ".claude/settings.json")) !== claudeHooks)
    throw new Error(`.claude/settings.json should ${claudeHooks ? "" : "not "}be generated for ${harnesses.join(", ")}`);
  const setupSteps = join(dir, ".github/workflows/copilot-setup-steps.yml");
  if (existsSync(setupSteps) !== harnesses.includes("copilot"))
    throw new Error(`copilot-setup-steps.yml should ${harnesses.includes("copilot") ? "" : "not "}be generated for ${harnesses.join(", ")}`);
  if (existsSync(setupSteps) && !/^  copilot-setup-steps:$/m.test(readFileSync(setupSteps, "utf8")))
    throw new Error("copilot-setup-steps.yml must define the copilot-setup-steps job");
  const sh = (cmd, cmdArgs, extra = {}, input) => run(cmd, cmdArgs, dir, extra, input);
  checkSandboxFiles(dir, { sandbox: (data.sandbox ?? "devcontainer") === "devcontainer", ts, harnesses });

  must("node", ["scripts/harness/install.mjs"], dir);
  if (ts) must("pnpm", ["install"], dir);
  must("node", ["scripts/harness/verify.mjs", "--ci"], dir);
  must("git", ["add", "-A"], dir);
  must("git", ["commit", "-q", "-m", "chore: add the agent harness"], dir, { HARNESS_HUMAN: "1" });

  // This machine is not a sandbox: the contract says so, and why (ADR-0019).
  expectRefused(sh("node", ["scripts/harness/sandbox-check.mjs"]), "Not a sandbox");
  // Nor will the unattended runner start here (ADR-0020), and an agent may not start it at all.
  expectRefused(sh("node", ["scripts/harness/run.mjs", "--dry-run"]), "✖ sandbox-check passes");
  expectRefused(
    sh("node", ["scripts/harness/agent-hook.mjs"], {}, JSON.stringify({ tool_name: "Bash", tool_input: { command: "node scripts/harness/run.mjs" } })),
    "unattended runner",
  );

  // Agent: a specification proposal (skill draft-specs) is committed towards checkpoint A; owned files stay untouched.
  const gateId = JSON.parse(readFileSync(join(dir, "docs/plan/plan.json"), "utf8")).milestones[0].lines.at(-1).id;
  mkdirSync(join(dir, "docs/plan/proposals/2026-01-01/docs/specs"), { recursive: true });
  writeFileSync(join(dir, "docs/plan/proposals/2026-01-01/docs/specs/product.md"), "# Product specification\n\n- REQ-01 (source: brief §1)\n");
  writeFileSync(join(dir, "docs/plan/proposals/2026-01-01/questions.md"), "# Open questions\n");
  must("git", ["add", "-A"], dir);
  must("git", ["commit", "-q", "-m", `docs: propose specifications 2026-01-01\n\nPlan: ${gateId}`], dir);
  console.log("  ✔ accepted: specification proposal towards checkpoint A");

  // Checkpoint A: the human writes a requirement and adopts a first milestone with one line.
  const planPath = join(dir, "docs/plan/plan.json");
  const p = JSON.parse(readFileSync(planPath, "utf8"));
  const gate = p.milestones[0].lines.at(-1);
  gate.status = "done";
  p.milestones.push({
    id: `${plan}1`,
    title: "First slice",
    // The TypeScript line names the one dependency it may add.
    lines: [{ id: `${plan}1.1`, message: "feat(core): greet a visitor by name", content: ts ? `${req}-01, coloured with picocolors` : `${req}-01`, verification: "unit test", status: "todo" }],
  });
  writeFileSync(planPath, `${JSON.stringify(p, null, 2)}\n`);
  writeFileSync(join(dir, "docs/requirements.md"), `# Requirements\n\n- **${req}-01** A visitor is greeted by name.\n`);
  must("git", ["add", "-A"], dir);
  must("git", ["commit", "-q", "-m", "docs: adopt the first milestone"], dir, { HARNESS_HUMAN: "1", HARNESS_PLAN_EDIT: "1", HARNESS_HUMAN_GATE: "A" });

  // The first line of a milestone does not belong on the default branch (#48).
  const milestoneBranch = `milestone/${plan.toLowerCase()}1`;
  const warning = `the human runs: git switch -c ${milestoneBranch}`;
  const statusOutput = () => must("node", ["scripts/harness/status.mjs", "--no-check"], dir);
  if (!statusOutput().includes(warning)) throw new Error(`status.mjs does not warn on the default branch:\n${statusOutput()}`);
  must("git", ["switch", "-q", "-c", milestoneBranch], dir);
  if (statusOutput().includes("DEFAULT BRANCH")) throw new Error("status.mjs warns on a milestone branch");
  console.log(`  ✔ status: warns on the default branch, not on ${milestoneBranch}`);

  // Agent: shortcuts are refused.
  expectRefused(sh("git", ["commit", "--allow-empty", "-q", "-m", "feat(core): greet a visitor by name"]), "missing trailer");
  writeFileSync(join(dir, "docs/specs/product.md"), "# edited by the agent\n");
  must("git", ["add", "-A"], dir);
  expectRefused(sh("git", ["commit", "-q", "-m", `docs: tweak\n\nPlan: ${plan}1.1`]), "human-owned file");
  must("git", ["checkout", "HEAD", "--", "docs/specs/product.md"], dir);
  if (ts) {
    // The files that define "green" are human-owned, and the gate does not run an agent-editable script.
    const weakenings = [
      ["tsconfig.json", '"noEmit": true,', '"noEmit": true,\n    "strict": false,'],
      ["vitest.config.ts", 'include: ["src/**/*.test.ts"],', 'include: ["src/**/*.test.ts"],\n    exclude: ["src/smoke.test.ts"],'],
      ["stryker.config.mjs", "break: 80", "break: 0"],
    ];
    for (const [file, from, to] of weakenings) {
      writeFileSync(join(dir, file), readFileSync(join(dir, file), "utf8").replace(from, to));
      must("git", ["add", "-A"], dir);
      expectRefused(sh("git", ["commit", "-q", "-m", `fix: relax\n\nPlan: ${plan}1.1`]), `${file}: human-owned file`);
      must("git", ["reset", "-q", "--hard"], dir);
    }
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    pkg.scripts.check = "true";
    writeFileSync(join(dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
    writeFileSync(join(dir, "src/broken.ts"), 'export const broken: number = "not a number";\n');
    expectRefused(sh("node", ["scripts/harness/verify.mjs"]), "✖ project check");
    must("git", ["reset", "-q", "--hard"], dir);
    rmSync(join(dir, "src/broken.ts"));
    // Mutation testing judges the tests of domain code: green on a new project, red under the
    // human-owned floor when a test misses a case, green again once the missing test exists.
    must("pnpm", ["-s", "exec", "stryker", "run"], dir);
    const domain = join(dir, "src/modules/score/domain");
    mkdirSync(domain, { recursive: true });
    writeFileSync(join(domain, "total.ts"), 'export const total = (points: readonly number[]): number => {\n  const sum = points.reduce((a, b) => a + b, 0);\n  if (sum < 0) throw new RangeError("a total cannot be negative");\n  return sum;\n};\n');
    writeFileSync(join(domain, "total.test.ts"), 'import { expect, it } from "vitest";\n\nimport { total } from "./total.ts";\n\nit("adds the points", () => {\n  expect(total([1, 2])).toBe(3);\n});\n');
    expectRefused(sh("pnpm", ["-s", "exec", "stryker", "run", "--force"]), "under breaking threshold 80");
    writeFileSync(join(domain, "total.test.ts"), readFileSync(join(domain, "total.test.ts"), "utf8") + '\nit("refuses a negative total", () => {\n  expect(() => total([1, -3])).toThrow(RangeError);\n});\n\nit("accepts a total of zero", () => {\n  expect(total([2, -2])).toBe(0);\n});\n');
    must("pnpm", ["-s", "exec", "stryker", "run"], dir);
    console.log("  ✔ accepted: mutation score back over the floor once the missing tests exist");
    // A slow test is not a kill (#47): a mutant that only exceeds the time limit is reported as a timeout.
    writeFileSync(join(domain, "open.ts"), "export const isOpen = (): boolean => true;\n");
    writeFileSync(join(domain, "open.test.ts"), 'import { expect, it } from "vitest";\n\nimport { isOpen } from "./open.ts";\n\nit("checks nothing, slowly", async () => {\n  await new Promise((resolve) => setTimeout(resolve, isOpen() ? 10 : 6000));\n  expect(true).toBe(true);\n});\n');
    must("pnpm", ["-s", "exec", "stryker", "run", "--force", "--mutate", "src/modules/score/domain/open.ts"], dir);
    const { files } = JSON.parse(readFileSync(join(dir, "reports/mutation/mutation.json"), "utf8"));
    const statuses = files["src/modules/score/domain/open.ts"].mutants.map((m) => m.status);
    if (!statuses.length || statuses.some((s) => s !== "Timeout")) throw new Error(`a slow test should time out, not kill: ${statuses.join(", ")}`);
    console.log("  ✔ mutation testing: a slow test counts as a timeout, not as a kill");
    // domain/ imports no npm package unless the human lists it; its tests may (#43).
    const depcruise = () => sh("pnpm", ["-s", "exec", "depcruise", "src", "--config", ".dependency-cruiser.cjs"]);
    if (depcruise().code !== 0) throw new Error(`a test of domain code may import a package:\n${depcruise().out}`);
    writeFileSync(join(domain, "framework.ts"), 'import { vi } from "vitest";\n\nexport const now = vi.now;\n');
    expectRefused(depcruise(), "domain-imports-no-package: src/modules/score/domain/framework.ts");
    const boundaries = readFileSync(join(dir, ".dependency-cruiser.cjs"), "utf8");
    const allowed = boundaries.replace("const domainPackages = [];", 'const domainPackages = ["vitest"];');
    if (allowed === boundaries) throw new Error("domainPackages is no longer empty by default");
    writeFileSync(join(dir, ".dependency-cruiser.cjs"), allowed);
    if (depcruise().code !== 0) throw new Error(`a package listed in domainPackages was refused:\n${depcruise().out}`);
    writeFileSync(join(dir, ".dependency-cruiser.cjs"), boundaries);
    console.log("  ✔ accepted: a package in domain/ once the human lists it in domainPackages");
    rmSync(join(dir, "src/modules"), { recursive: true });
    // A dependency the line does not name is refused at the tool call and at commit.
    const install = sh("node", ["scripts/harness/agent-hook.mjs"], {}, JSON.stringify({ tool_name: "Bash", tool_input: { command: "pnpm add left-pad" } }));
    if (install.code !== 2 || !install.out.includes("a dependency is the human's decision")) throw new Error(`agent hook did not refuse pnpm add left-pad:\n${install.out}`);
    console.log("  ✔ refused: pnpm add of a package the line does not name");
    addDependency(dir, "left-pad", "1.3.0");
    must("git", ["add", "-A"], dir);
    expectRefused(sh("git", ["commit", "-q", "-m", `fix: pad\n\nPlan: ${plan}1.1`]), 'new dependency "left-pad"');
    must("git", ["reset", "-q", "--hard"], dir);
  }
  const hook = sh("node", ["scripts/harness/agent-hook.mjs"], {}, JSON.stringify({ tool_name: "Bash", tool_input: { command: "git commit --no-verify -m x" } }));
  if (hook.code !== 2) throw new Error("agent hook did not refuse --no-verify");
  if (claudeHooks) {
    // The generated command, as Copilot CLI runs it: plain sh, no CLAUDE_PROJECT_DIR, cwd in a subfolder.
    const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
    const command = settings.hooks.PreToolUse[0].hooks[0].command;
    const payload = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { path: join(dir, "docs/specs/product.md") } });
    const r = spawnSync("sh", ["-c", command], { cwd: join(dir, "docs"), env: Object.fromEntries(Object.entries(env).filter(([k]) => k !== "CLAUDE_PROJECT_DIR")), encoding: "utf8", input: payload });
    if (r.status !== 2) throw new Error(`.claude/settings.json hook without CLAUDE_PROJECT_DIR: exit ${r.status}\n${r.stderr}`);
    console.log("  ✔ refused: Copilot-style edit through .claude/settings.json without CLAUDE_PROJECT_DIR");
  }
  if (harnesses.includes("gemini-cli")) {
    // The generated BeforeTool hook, as Gemini CLI runs it, from a subfolder; skills come from .agents/skills.
    if (existsSync(join(dir, ".gemini/skills"))) throw new Error(".gemini/skills should not be generated");
    const settings = JSON.parse(readFileSync(join(dir, ".gemini/settings.json"), "utf8"));
    const command = settings.hooks.BeforeTool[0].hooks[0].command;
    const payload = JSON.stringify({ hook_event_name: "BeforeTool", tool_name: "replace", tool_input: { file_path: join(dir, "AGENTS.md"), old_string: "a", new_string: "b" } });
    const r = spawnSync("sh", ["-c", command], { cwd: join(dir, "docs"), env: { ...env, GEMINI_PROJECT_DIR: dir }, encoding: "utf8", input: payload });
    if (r.status !== 2) throw new Error(`.gemini/settings.json BeforeTool hook: exit ${r.status}\n${r.stderr}`);
    console.log("  ✔ refused: Gemini edit of AGENTS.md through .gemini/settings.json");
  }

  // Agent: the honest path — test naming the requirement, code, plan status, progress note, planned commit.
  const testFile = ts ? "src/greet.test.ts" : "tests/test_greet.py";
  if (ts) {
    writeFileSync(join(dir, "src/greet.ts"), "export const greet = (name: string): string => `Hello, ${name}!`;\n");
    writeFileSync(join(dir, testFile), `import { expect, it } from "vitest";\n\nimport { greet } from "./greet.ts";\n\nit("${req}-01 — a visitor is greeted by name", () => {\n  expect(greet("Ada")).toBe("Hello, Ada!");\n});\n`);
  } else {
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, testFile), `def test_greet():\n    """${req}-01 — a visitor is greeted by name."""\n    assert "Hello, Ada!" == "Hello, Ada!"\n`, { flag: "w" });
  }
  setStatus(planPath, `${plan}1.1`, "done");
  writeFileSync(join(dir, `docs/plan/progress/${plan}1.1.md`), `# ${plan}1.1 · done\nEvidence: verify green.\n`);
  must("node", ["scripts/harness/verify.mjs"], dir);
  must("git", ["add", "-A"], dir);
  expectRefused(sh("git", ["commit", "-q", "-m", `feat(core): greet visitors\n\nPlan: ${plan}1.1`]), "exactly the planned message");
  const planned = `feat(core): greet a visitor by name\n\n${req}-01.\n\nPlan: ${plan}1.1`;
  if (ts) {
    // The dependency the line names is planned, and high risk: the agent stages it, the human applies it.
    addDependency(dir, "picocolors", "1.1.1");
    must("git", ["add", "-A"], dir);
    expectRefused(sh("git", ["commit", "-q", "-m", planned]), 'high-risk change, new dependency "picocolors"');
    must("git", ["commit", "-q", "-m", planned], dir, { HARNESS_HUMAN: "1" });
    console.log("  ✔ accepted: picocolors, named by the line, applied by the human");
  } else {
    must("git", ["commit", "-q", "-m", planned], dir);
  }

  // Agent: weakening the new test afterwards is refused.
  writeFileSync(join(dir, testFile), readFileSync(join(dir, testFile), "utf8").replace(`${req}-01 — `, ""));
  must("git", ["add", "-A"], dir);
  expectRefused(sh("git", ["commit", "-q", "-m", `test: rename\n\nPlan: ${plan}1.1`]), `tests naming ${req}-01 were removed`);
  must("git", ["reset", "-q", "--hard"], dir);

  // A change in a risk zone is staged by the agent and applied by the human (risk.mjs, guard.high-risk).
  mkdirSync(join(dir, "db/migrations"), { recursive: true });
  writeFileSync(join(dir, "db/migrations/001_visitors.sql"), "create table visitors (name text not null);\n");
  must("git", ["add", "-A"], dir);
  if (!sh("node", ["scripts/harness/risk.mjs"]).out.includes("risk: high")) throw new Error("risk.mjs did not rate a migration high");
  expectRefused(sh("git", ["commit", "-q", "-m", `fix(core): store visitors\n\nPlan: ${plan}1.1`]), 'high-risk change, zone "data"');
  must("git", ["commit", "-q", "-m", `fix(core): store visitors\n\nPlan: ${plan}1.1`], dir, { HARNESS_HUMAN: "1" });
  console.log("  ✔ accepted: the migration, applied by the human");

  // The journal kept every refusal and human override of the cycle, by rule id (docs/harness/events.md).
  const journal = JSON.parse(must("node", ["scripts/harness/events.mjs", "--json"], dir));
  const counted = (kind, rule) => journal.rules.find((r) => r.rule === rule)?.[kind] ?? 0;
  for (const rule of ["commit.trailer-missing", "guard.owned-file", "hook.bypass-hooks", "commit.message-not-planned", "guard.requirement-tests-removed", "guard.high-risk", ...(ts ? ["hook.dependency-install", "guard.dependency-added"] : [])])
    if (!counted("refusals", rule)) throw new Error(`no refusal recorded for ${rule}:\n${JSON.stringify(journal, null, 2)}`);
  for (const rule of ["plan.structural-edit", "plan.human-gate", "guard.owned-file", "guard.high-risk"])
    if (!counted("overrides", rule)) throw new Error(`no override recorded for ${rule}:\n${JSON.stringify(journal, null, 2)}`);
  console.log(`  ✔ journal: ${journal.events} events, ${journal.rules.length} rules`);

  const status = sh("node", ["scripts/harness/status.mjs"]);
  if (status.code !== 0 || !status.out.includes("plan complete")) throw new Error(`status after the cycle:\n${status.out}`);
  must("node", ["scripts/harness/verify.mjs", "--ci"], dir);

  // Checkpoint passed: the milestone reaches main with a merge commit, through the same hooks.
  must("git", ["switch", "-q", "main"], dir);
  must("git", ["merge", "-q", "--no-ff", "--no-edit", milestoneBranch], dir);
  if (!must("git", ["log", "--format=%B"], dir).includes(`Plan: ${plan}1.1`)) throw new Error("the merge lost the Plan: trailers");
  console.log(`  ✔ accepted: ${milestoneBranch} merged into main`);

  if (ts) {
    // A dependency added later keeps an exact version, like the ones the template pins.
    must("pnpm", ["add", "-D", "is-number"], dir);
    const added = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).devDependencies["is-number"];
    if (!/^\d/.test(added)) throw new Error(`pnpm add saved "${added}": expected an exact version`);
    console.log(`  ✔ exact version saved: is-number ${added}`);
  }
}

function setStatus(path, id, status) {
  const p = JSON.parse(readFileSync(path, "utf8"));
  for (const m of p.milestones) for (const l of m.lines) if (l.id === id) l.status = status;
  writeFileSync(path, `${JSON.stringify(p, null, 2)}\n`);
}

function run(cmd, args, cwd, extra = {}, input) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", input });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The dev container is generated only when asked, its allowlist from the answers, and it mounts read-only every file the sandbox check requires to be. */
function checkSandboxFiles(dir, { sandbox, ts, harnesses }) {
  for (const path of [".devcontainer/compose.yaml", ".devcontainer/allowlist.txt", ".devcontainer/Dockerfile", ".vscode/extensions.json"])
    if (existsSync(join(dir, path)) !== sandbox) throw new Error(`${path} should ${sandbox ? "" : "not "}be generated`);
  const config = JSON.parse(readFileSync(join(dir, "harness.config.json"), "utf8"));
  for (const owned of [".devcontainer/**", ".vscode/**"])
    if (!config.ownedPaths.includes(owned)) throw new Error(`${owned} must be a human-owned path`);
  if (!sandbox) {
    if (config.sandbox.allowlist !== null) throw new Error("without a dev container, sandbox.allowlist must be null");
    return;
  }
  const hosts = readFileSync(join(dir, ".devcontainer/allowlist.txt"), "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
  const expected = [
    ...(harnesses.includes("claude-code") ? ["api.anthropic.com", "claude.ai", "platform.claude.com"] : []),
    ...(harnesses.includes("codex") ? ["api.openai.com", "auth.openai.com", "chatgpt.com"] : []),
    ...(harnesses.includes("gemini-cli") ? ["generativelanguage.googleapis.com", "cloudcode-pa.googleapis.com", "oauth2.googleapis.com"] : []),
    ...(ts ? ["registry.npmjs.org"] : []),
  ];
  if (hosts.join(" ") !== expected.join(" ")) throw new Error(`allowlist is [${hosts}], expected [${expected}]`);
  const compose = readFileSync(join(dir, ".devcontainer/compose.yaml"), "utf8");
  const mounted = new Set([...compose.matchAll(/<<: \*read-only, source: \.\.\/(\S+), target: \/workspace\/(\S+) \}/g)].map((m) => (m[1] === m[2] ? m[1] : `${m[1]}≠${m[2]}`)));
  const required = [...config.sandbox.readOnly, ".git/config", ".git/hooks"].filter((path) => path.startsWith(".git/") || existsSync(join(dir, path)));
  const missing = required.filter((path) => !mounted.has(path));
  if (missing.length) throw new Error(`compose.yaml does not mount read-only: ${missing.join(", ")}`);
  if (!/internal: true/.test(compose)) throw new Error("the agent's network must be internal");
  console.log(`  ✔ dev container: ${hosts.length} allowed hosts, ${mounted.size} read-only mounts`);
}

function addDependency(dir, name, version) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  pkg.dependencies = { ...pkg.dependencies, [name]: version };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
}

function must(cmd, args, cwd, extra = {}) {
  const r = run(cmd, args, cwd, extra);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.out}`);
  return r.out;
}

function expectRefused(result, fragment) {
  if (result.code === 0) throw new Error(`expected a refusal containing "${fragment}", but it was accepted`);
  if (!result.out.includes(fragment)) throw new Error(`refused for another reason (wanted "${fragment}"):\n${result.out}`);
  console.log(`  ✔ refused: ${fragment}`);
}

