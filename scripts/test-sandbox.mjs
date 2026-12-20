// Integration test of the generated dev container (ADR-0019): generate a project, start its sandbox
// with the Dev Containers CLI, and check from inside that the contract holds and the work still works.
//   node scripts/test-sandbox.mjs [--keep]
// Needs: git, Node ≥ 22, uv (uvx copier), pnpm, Docker with Compose, and the devcontainer CLI
// (npm install -g @devcontainers/cli). Run from a clean, committed checkout.
// SANDBOX_TEST_CA=<file>: for a machine whose network re-terminates TLS, the test image trusts that CA
// bundle (a test-only Dockerfile; the generated one is unchanged).
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const template = resolve(import.meta.dirname, "..");
const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "craft-sandbox-"));
const dir = join(work, "project");
const identity = { GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" };
const env = { ...process.env, ...identity };
for (const name of ["HARNESS_HUMAN", "HARNESS_PLAN_EDIT", "HARNESS_HUMAN_GATE", "HARNESS_ALLOW_TEST_CHANGE"]) delete env[name];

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

function run(cmd, args, cwd, extra = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function must(cmd, args, cwd, extra = {}) {
  const r = run(cmd, args, cwd, extra);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.out}`);
  return r.out;
}
