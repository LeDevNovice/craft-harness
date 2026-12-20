// Integration test of the generated dev container (ADR-0019): generate a project, start its sandbox
// with the Dev Containers CLI, and check from inside that the contract holds and the work still works.
//   node scripts/test-sandbox.mjs [--keep]
// Needs: git, Node ≥ 22, uv (uvx copier), pnpm, Docker with Compose, and the devcontainer CLI
// (npm install -g @devcontainers/cli). Run from a clean, committed checkout.
// SANDBOX_TEST_CA=<file>: for a machine whose network re-terminates TLS, the test image trusts that CA
// bundle (a test-only Dockerfile; the generated one is unchanged).
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, chownSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Plays one plan line the honest way, through the real git hooks, then prints a Claude Code result.
const SCRIPTED_AGENT = `const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const id = process.argv.at(-1).match(/plan line (\\S+) only/)[1];
const planPath = "docs/plan/plan.json";
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
const line = plan.milestones.flatMap((m) => m.lines).find((l) => l.id === id);
line.status = "done";
fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\\n");
const word = line.message.split(" ").at(-1);
fs.writeFileSync("src/" + word + ".ts", "export const " + word + " = " + JSON.stringify(word) + ";\\n");
fs.mkdirSync("docs/plan/progress", { recursive: true });
fs.writeFileSync("docs/plan/progress/" + id + ".md", "# " + id + " · done · 2026-12-20\\nDone: " + word + ".\\n");
execFileSync("git", ["add", "-A"], { stdio: "inherit" });
execFileSync("git", ["commit", "-q", "-m", line.message + "\\n\\nPlan: " + id], { stdio: "inherit" });
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "scripted-" + id, model: "scripted" }) + "\\n");
process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, duration_ms: 1000, session_id: "scripted-" + id, usage: { input_tokens: 1, output_tokens: 1 } }) + "\\n");
`;

const template = resolve(import.meta.dirname, "..");
const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "craft-sandbox-"));
const dir = join(work, "project");
const identity = { GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
const env = { ...process.env, ...identity };
const AS_OWNER = "\u0000as-owner"; // marks run() calls made as the files' owner (see owner())
// As root, the files are handed to uid 1000 below: let the host's git (the runner, the human) read them.
if (process.getuid?.() === 0) Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" });
// No human override and no agent marker: the runner refuses to start from an agent session.
for (const name of Object.keys(env))
  if (/^(HARNESS_.*|AGENT|AI_AGENT|CLAUDECODE|CLAUDE_CODE_.*|CODEX_.*|GEMINI_CLI|CURSOR_AGENT)$/.test(name)) delete env[name];

let devcontainerArgs = ["--workspace-folder", dir];
let failed = false;
try {
  must("uvx", ["copier", "copy", "--defaults", "--vcs-ref", "HEAD", "-d", "project_name=Sandbox Demo", "-d", 'harnesses=["claude-code","codex","gemini-cli"]', template, dir], template);
  must("node", ["scripts/harness/install.mjs"], dir);
  must("pnpm", ["install"], dir);
  must("git", ["add", "-A"], dir);
  must("git", ["commit", "-q", "-m", "chore: add the agent harness"], dir, { HARNESS_HUMAN: "1" });

  if (process.env.SANDBOX_TEST_CA) useTestCa(process.env.SANDBOX_TEST_CA);
  // The container's user takes the host user's uid; root (uid 0) cannot be mapped, so give the files to 1000.
  if (process.getuid?.() === 0) must("chown", ["-R", "1000:1000", dir], dir);

  // Buildx ≥ 0.37.2 refuses the CLI's generated Dockerfile, outside the build context, unless Compose
  // grants it (docker/compose#14285): lift that check for this build only (docs/harness/security.md).
  must("devcontainer", ["up", ...devcontainerArgs], dir, { BUILDX_BAKE_ENTITLEMENTS_FS: "0" });
  const inside = (command) => run("devcontainer", ["exec", ...devcontainerArgs, "sh", "-c", command], dir);
  const mustInside = (command, what) => {
    const r = inside(command);
    if (r.code !== 0) throw new Error(`${what} failed inside the sandbox:\n${r.out}`);
    console.log(`  ✔ ${what}`);
    return r.out;
  };

  mustInside("node scripts/harness/sandbox-check.mjs", "sandbox-check: all checks hold");
  mustInside("pnpm install --frozen-lockfile && pnpm -s check", "pnpm install --frozen-lockfile through the proxy, then pnpm check");
  const versions = mustInside("claude --version && codex --version && gemini --version", "each harness CLI starts");
  console.log(`    ${versions.trim().split("\n").join(" · ")}`);

  const writes = mustInside(
    `node -e 'for (const p of ["src/probe.ts", ".claude/settings.json", ".vscode/tasks.json", ".git/config", ".git/hooks/pre-commit", "AGENTS.md", "scripts/harness/guard.mjs", ".devcontainer/allowlist.txt"]) { try { require("fs").appendFileSync(p, ""); console.log("writable " + p); if (p.startsWith("src/")) require("fs").unlinkSync(p) } catch (e) { console.log("refused " + p) } }'`,
    "write probes ran",
  );
  if (!/writable src\/probe\.ts/.test(writes)) throw new Error(`the workspace must stay writable:\n${writes}`);
  if ((writes.match(/^writable /gm) ?? []).length !== 1) throw new Error(`a harness file is writable:\n${writes}`);
  console.log("  ✔ the workspace is writable, every harness file refuses writes");

  const probes = mustInside(
    `node -e 'const http = require("http"); const go = (h) => new Promise((d) => { const r = http.request({ host: "egress", port: 3128, method: "CONNECT", path: h + ":443", timeout: 8000 }); r.on("connect", (res, s) => { s.destroy(); d(res.statusCode) }); r.on("response", (res) => d(res.statusCode)); r.on("error", (e) => d(e.code)); r.on("timeout", () => { r.destroy(); d("timeout") }); r.end() }); (async () => { for (const h of process.argv.slice(1)) console.log((await go(h)) + " " + h) })()' api.anthropic.com api.openai.com cloudcode-pa.googleapis.com registry.npmjs.org github.com raw.githubusercontent.com pastebin.com`,
    "proxy probes ran",
  );
  for (const host of ["api.anthropic.com", "api.openai.com", "cloudcode-pa.googleapis.com", "registry.npmjs.org"])
    if (!probes.includes(`200 ${host}`)) throw new Error(`the proxy should let ${host} through:\n${probes}`);
  for (const host of ["github.com", "raw.githubusercontent.com", "pastebin.com"])
    if (!probes.includes(`403 ${host}`)) throw new Error(`the proxy should refuse ${host}:\n${probes}`);
  console.log("  ✔ the proxy lets the allowlist through and refuses the rest");

  const gate = JSON.parse(readFileSync(join(dir, "docs/plan/plan.json"), "utf8")).milestones[0].lines.at(-1).id;
  mustInside(
    `mkdir -p docs/plan/proposals/2026-01-01 && printf '# Open questions\\n' > docs/plan/proposals/2026-01-01/questions.md && git add -A && git commit -q -m 'docs: propose specifications 2026-01-01' -m 'Plan: ${gate}'`,
    "the agent commits through the git hooks, with the identity passed in",
  );
  const author = mustInside("git log -1 --format='%an <%ae>'", "the commit is in the repository").trim();
  if (author !== "Ada <ada@example.com>") throw new Error(`unexpected author ${author}`);

  // The unattended runner (ADR-0020): sessions through devcontainer exec, judged on the host.
  adoptMilestone(gate);
  const dry = must("node", ["scripts/harness/run.mjs", "--dry-run"], dir, owner());
  if (!/M1\.1 — [\s\S]*M1\.2 — [\s\S]*then stop: line cap \(2\); next would be M1\.3/.test(dry)) throw new Error(`unexpected dry run:\n${dry}`);
  console.log("  ✔ run.mjs --dry-run: preconditions hold through devcontainer exec, two lines, then the cap");
  const unattended = must("node", ["scripts/harness/run.mjs"], dir, owner());
  if (!/✔ M1\.1 → done[\s\S]*✔ M1\.2 → done[\s\S]*stopped: line cap \(2\); next is M1\.3/.test(unattended)) throw new Error(`unexpected run:\n${unattended}`);
  console.log("  ✔ run.mjs: two lines done in fresh sessions inside the sandbox, re-checked on a clean checkout, stopped at the cap");
  console.log(unattended.trim().replace(/^/gm, "    "));
  const runs = must("node", ["scripts/harness/events.mjs", "--runs"], dir, owner());
  if (!/2\/2 done · stopped: line cap/.test(runs)) throw new Error(`unexpected journal:\n${runs}`);
  console.log("  ✔ events.mjs --runs shows the run");

  // Each real CLI starts through the adapter's command. Without a sign-in its session fails, and the
  // runner says why instead of trusting it.
  for (const [harness, reason] of [
    ["claude-code", /M1\.3 → failed: the harness reported authentication_failed/],
    ["codex", /M1\.3 → failed: the harness exited 1 without a result/],
    ["gemini-cli", /M1\.3 → failed: the harness exited \d+ without a result/],
  ]) {
    const r = run("node", ["scripts/harness/run.mjs", "--harness", harness, "--max-lines", "1"], dir, owner());
    if (r.code !== 1 || !reason.test(r.out)) throw new Error(`${harness}: unexpected run (exit ${r.code}):\n${r.out}`);
    console.log(`  ✔ ${harness} starts headless in the sandbox; signed out, its session is judged failed`);
  }
  console.log("\n✔ the dev container passes the sandbox contract and the agent cycle works inside it");
} catch (error) {
  failed = true;
  console.error(`\n✖ ${error.message}`);
} finally {
  run("docker", ["compose", "-p", "sandbox-demo-sandbox", "down", "-v", "--remove-orphans"], dir);
  if (!keep) rmSync(work, { recursive: true, force: true });
  else console.log(`kept: ${dir}`);
}
process.exit(failed ? 1 : 0);

/** Checkpoint A: three trivial lines, played by a scripted agent through runner.command (max 2 a run). */
function adoptMilestone(gateId) {
  const planPath = join(dir, "docs/plan/plan.json");
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  plan.milestones[0].lines.find((l) => l.id === gateId).status = "done";
  plan.milestones.push({
    id: "M1",
    title: "Constants",
    lines: ["one", "two", "three"].map((word, i) => ({
      id: `M1.${i + 1}`,
      message: `feat(core): add the constant ${word}`,
      content: `export ${word}`,
      verification: "pnpm check",
      status: "todo",
    })),
  });
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  const configPath = join(dir, "harness.config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  // The same devcontainer exec as this test (with SANDBOX_TEST_CA, its own devcontainer.json).
  config.runner = { ...config.runner, exec: ["devcontainer", "exec", ...devcontainerArgs], command: ["node", "tools/scripted-agent.cjs"], parser: "claude-code", maxLines: 2, sessionMinutes: 5 };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(join(dir, "tools"), { recursive: true });
  writeFileSync(join(dir, "tools/scripted-agent.cjs"), SCRIPTED_AGENT);
  must("pnpm", ["-s", "exec", "prettier", "--write", "harness.config.json", "tools/scripted-agent.cjs"], dir);
  must("git", ["add", "-A"], dir);
  must("git", ["commit", "-q", "-m", "docs: adopt the first milestone"], dir, { HARNESS_HUMAN: "1", HARNESS_PLAN_EDIT: "1", HARNESS_HUMAN_GATE: "A" });
  if (process.getuid?.() === 0) must("chown", ["-R", "1000:1000", dir], dir);
}

/** A test-only image that trusts the given CA, and a devcontainer.json that uses it. */
function useTestCa(ca) {
  copyFileSync(ca, join(dir, "ca.crt"));
  appendFileSync(join(dir, ".git/info/exclude"), "ca.crt\n");
  const dockerfile = readFileSync(join(dir, ".devcontainer/Dockerfile"), "utf8").replace(
    /^(FROM .*\n)/m,
    "$1COPY --from=project ca.crt /etc/test-ca.crt\nENV NODE_EXTRA_CA_CERTS=/etc/test-ca.crt\n",
  );
  writeFileSync(join(work, "Dockerfile.test"), dockerfile);
  writeFileSync(
    join(work, "override.yaml"),
    `services:\n  agent:\n    build:\n      dockerfile: ${join(work, "Dockerfile.test")}\n    environment:\n      NODE_EXTRA_CA_CERTS: /etc/test-ca.crt\n`,
  );
  const config = JSON.parse(readFileSync(join(dir, ".devcontainer/devcontainer.json"), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  config.dockerComposeFile = [join(dir, ".devcontainer/compose.yaml"), join(work, "override.yaml")];
  writeFileSync(join(work, "devcontainer.json"), JSON.stringify(config, null, 2));
  devcontainerArgs = [...devcontainerArgs, "--config", join(work, "devcontainer.json")];
}

/**
 * The runner runs as the files' owner, as it would for you: as root, the files belong to uid 1000, and
 * branches the runner creates must stay writable from the container. The Docker socket's group lets
 * that user reach Docker.
 */
function owner() {
  if (process.getuid?.() !== 0) return {};
  chmodSync(work, 0o755); // mkdtemp makes it private to root
  const home = join(work, "home-1000");
  mkdirSync(home, { recursive: true });
  chownSync(home, 1000, 1000);
  return { HOME: home, [AS_OWNER]: String(statSync("/var/run/docker.sock").gid) };
}

function run(cmd, args, cwd, extra = {}) {
  const { [AS_OWNER]: gid, ...vars } = extra;
  const ids = gid ? { uid: 1000, gid: Number(gid) } : {};
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...vars }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...ids });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function must(cmd, args, cwd, extra = {}) {
  const r = run(cmd, args, cwd, extra);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.out}`);
  return r.out;
}

