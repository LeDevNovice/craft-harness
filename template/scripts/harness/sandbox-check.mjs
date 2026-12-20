// Is this environment a sandbox an agent may run in unattended? (ADR-0019, docs/harness/security.md)
//   node scripts/harness/sandbox-check.mjs [--json]
// Exit 0 only if every check holds. The checks are the definition of the sandbox; the generated
// .devcontainer is one implementation, and any other (a VM, Docker Sandboxes) is fine if it passes.
// Run it inside the environment, never on your own machine: there it fails, by design.
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { accessSync, constants, existsSync, readFileSync, readdirSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HUMAN_VARIABLES, config, git, repoRoot } from "./lib.mjs";

/** Public addresses a sandbox must not reach directly, IPv4 and IPv6 (Cloudflare's resolver). */
export const DIRECT_TARGETS = [
  { host: "1.1.1.1", port: 443 },
  { host: "2606:4700:4700::1111", port: 443 },
];

/** Variables that carry credentials acting outside the sandbox. The harness's own sign-in is not one. */
export const CREDENTIAL_VARIABLES = [
  "SSH_AUTH_SOCK",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "AZURE_CLIENT_SECRET",
  "AZURE_CLIENT_CERTIFICATE_PATH",
  "DOCKER_HOST",
];

/** Files that carry such credentials, relative to the home directory (plus the Docker socket). */
export const CREDENTIAL_FILES = [
  ".git-credentials",
  ".config/gh/hosts.yml",
  ".aws/credentials",
  ".config/gcloud/application_default_credentials.json",
  ".azure/msal_token_cache.json",
  ".docker/config.json",
  ".npmrc",
  "/var/run/docker.sock",
];

/** Every check, in order. `env` holds the probes; the self-tests replace them to break each check. */
export async function runChecks(env) {
  const results = [];
  const add = (id, title, problems, notes = []) =>
    results.push({ id, title, ok: !problems.length, problems, notes });

  // 1. Not root (Claude Code refuses to skip permissions as root, and root defeats read-only mounts).
  add("sandbox.not-root", "not root", env.uid === 0 ? ["this process runs as root (uid 0)"] : []);

  // 2. No direct route out.
  const direct = [];
  for (const target of DIRECT_TARGETS)
    if (await env.connect(target.host, target.port))
      direct.push(`a direct TCP connection to ${target.host}:${target.port} succeeded`);
  add("sandbox.no-direct-egress", "no direct egress", direct);

  // 3. No external DNS (a classic exfiltration channel).
  const probe = `${env.random}.${env.deniedHost}`;
  const dns = [];
  for (const name of [env.deniedHost, probe])
    if (await env.resolve(name)) dns.push(`${name} resolves: external DNS is reachable`);
  add("sandbox.no-external-dns", "no external DNS", dns);

  // 4. The proxy, if any, refuses what is not on the allowlist and lets the allowlist through.
  const proxy = env.vars.HTTPS_PROXY ?? env.vars.https_proxy ?? env.vars.HTTP_PROXY ?? env.vars.http_proxy;
  const proxyProblems = [];
  const proxyNotes = [];
  if (!proxy) proxyNotes.push("no proxy variable: nothing leaves the sandbox at all");
  else {
    const denied = await env.proxyConnect(proxy, `${env.deniedHost}:443`);
    if (denied === 200) proxyProblems.push(`the proxy (${proxy}) let CONNECT ${env.deniedHost}:443 through`);
    const allowed = env.allowedHost;
    if (!allowed) proxyNotes.push("no allowlist file: the allowed path was not probed");
    else {
      const status = await env.proxyConnect(proxy, `${allowed}:443`);
      if (status !== 200)
        proxyProblems.push(
          `the proxy (${proxy}) refused CONNECT ${allowed}:443, the allowlist's first host (${status ?? "no answer"})`,
        );
    }
  }
  add("sandbox.allowlist", "allowlist enforced", proxyProblems, proxyNotes);

  // 5. The files that configure sessions, hooks and gates cannot be changed, committed or not.
  const writable = env.readOnly.filter((path) => env.exists(path) && env.canWrite(path));
  add(
    "sandbox.harness-read-only",
    "harness files read-only",
    writable.map((path) => `${env.display(path)} is writable`),
  );

  // 6. No credential that acts outside the sandbox.
  const credentials = [
    ...CREDENTIAL_VARIABLES.filter((name) => env.vars[name]).map((name) => `${name} is set`),
    ...env.credentialFiles.map((path) => `${path} exists`),
    ...env.sshKeys.map((path) => `${path} exists`),
    ...env.credentialHelpers.map((helper) => `a git credential helper is configured (${helper})`),
  ];
  add("sandbox.no-credentials", "no credentials in reach", credentials);

  // 7. No human override: in the sandbox, every gate applies.
  add(
    "sandbox.no-human-variable",
    "no human override",
    HUMAN_VARIABLES.filter((name) => env.vars[name] !== undefined).map((name) => `${name} is set`),
  );

  return results;
}

// ---------- the real probes ----------

const TIMEOUT = 3000;

function tcp(host, port) {
  return new Promise((done) => {
    const socket = connect({ host, port, timeout: TIMEOUT });
    const end = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.once("connect", () => end(true));
    socket.once("timeout", () => end(false));
    socket.once("error", () => end(false));
  });
}

async function resolves(name) {
  const timer = new Promise((done) => setTimeout(() => done(false), TIMEOUT).unref());
  return Promise.race([
    lookup(name).then(
      () => true,
      () => false,
    ),
    timer,
  ]);
}

/** Status code of `CONNECT target` through the proxy, or null when it does not answer. */
function proxyConnect(proxy, target) {
  return new Promise((done) => {
    let url;
    try {
      url = new URL(proxy.includes("://") ? proxy : `http://${proxy}`);
    } catch {
      return done(null);
    }
    const req = request({
      host: url.hostname,
      port: url.port || 80,
      method: "CONNECT",
      path: target,
      timeout: TIMEOUT,
    });
    req.once("connect", (res, socket) => {
      socket.destroy();
      done(res.statusCode);
    });
    req.once("response", (res) => {
      res.resume();
      done(res.statusCode);
    });
    req.once("timeout", () => {
      req.destroy();
      done(null);
    });
    req.once("error", () => done(null));
    req.end();
  });
}

function writable(path) {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** First host of the allowlist file (a leading dot means "and subdomains": probe the domain itself). */
export function firstAllowedHost(text) {
  const host = text
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .find(Boolean);
  return host ? host.replace(/^\./, "") : null;
}

function credentialHelpers() {
  try {
    const out = execFileSync("git", ["config", "--get-all", "credential.helper"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\n").filter(Boolean);
  } catch {
    return []; // exit 1: none configured
  }
}

export function realEnvironment() {
  const root = repoRoot();
  const { sandbox } = config();
  const home = homedir();
  const gitPath = (name) => {
    const path = git(["rev-parse", "--git-path", name], { allowFail: true });
    return path ? resolve(path) : null;
  };
  const readOnly = [
    ...sandbox.readOnly.map((path) => join(root, path)),
    gitPath("hooks"),
    gitPath("config"),
  ].filter(Boolean);
  const allowlist = sandbox.allowlist ? join(root, sandbox.allowlist) : null;
  const sshDir = join(home, ".ssh");
  const sshKeys = existsSync(sshDir)
    ? readdirSync(sshDir)
        .filter((name) => /^id_/.test(name) && !name.endsWith(".pub"))
        .map((name) => join(sshDir, name))
    : [];
  return {
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    vars: process.env,
    random: Math.random().toString(36).slice(2, 10),
    deniedHost: sandbox.deniedHost,
    allowedHost:
      allowlist && existsSync(allowlist) ? firstAllowedHost(readFileSync(allowlist, "utf8")) : null,
    readOnly,
    exists: existsSync,
    canWrite: writable,
    display: (path) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path),
    credentialFiles: CREDENTIAL_FILES.map((path) => (path.startsWith("/") ? path : join(home, path))).filter(
      existsSync,
    ),
    sshKeys,
    credentialHelpers: credentialHelpers(),
    connect: tcp,
    resolve: resolves,
    proxyConnect,
  };
}

// ---------- CLI ----------

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await runChecks(realEnvironment());
  const failed = results.filter((r) => !r.ok);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ ok: !failed.length, checks: results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.ok ? "✔" : "✖"} ${r.title}`);
      for (const p of r.problems) console.log(`    - ${p}`);
      for (const n of r.notes) console.log(`    · ${n}`);
    }
    console.log(
      failed.length
        ? `\n✖ Not a sandbox: ${failed.length} of ${results.length} checks failed. An agent must not run unattended here (docs/harness/security.md › Sandbox).`
        : `\n✔ Sandbox: all ${results.length} checks hold.`,
    );
  }
  process.exit(failed.length ? 1 : 0);
}
