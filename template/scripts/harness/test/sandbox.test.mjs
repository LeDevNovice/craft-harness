// The sandbox is a contract checked by script (ADR-0019): every check must fail when its condition is
// broken. The probes are simulated here; the real ones run inside the generated dev container.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { firstAllowedHost, runChecks } from "../sandbox-check.mjs";
import { makeRepo } from "./helpers.mjs";

/** A sandbox that holds every check; each test breaks one thing. */
function sandbox(overrides = {}) {
  return {
    uid: 1000,
    vars: { HTTPS_PROXY: "http://egress:3128", GIT_AUTHOR_NAME: "Ada" },
    random: "c2VjcmV0",
    deniedHost: "example.com",
    allowedHost: "api.anthropic.com",
    readOnly: ["/w/.claude", "/w/scripts/harness", "/w/.git/hooks", "/w/.git/config", "/w/.vscode"],
    exists: (path) => path !== "/w/.vscode",
    canWrite: () => false,
    display: (path) => path.replace("/w/", ""),
    credentialFiles: [],
    sshKeys: [],
    credentialHelpers: [],
    connect: async () => false,
    resolve: async () => false,
    proxyConnect: async (_proxy, target) => (target === "api.anthropic.com:443" ? 200 : 403),
    ...overrides,
  };
}

async function failing(overrides) {
  const results = await runChecks(sandbox(overrides));
  return Object.fromEntries(results.filter((r) => !r.ok).map((r) => [r.id, r.problems]));
}

describe("sandbox-check.mjs", () => {
  it("passes when every check holds", async () => {
    const results = await runChecks(sandbox());
    assert.equal(results.length, 7);
    assert.deepEqual(
      results.filter((r) => !r.ok),
      [],
    );
  });

  it("fails as root", async () => {
    assert.deepEqual(Object.keys(await failing({ uid: 0 })), ["sandbox.not-root"]);
  });

  it("fails when a public address is reachable directly, over IPv4 or IPv6", async () => {
    const v6 = await failing({ connect: async (host) => host.includes(":") });
    assert.deepEqual(Object.keys(v6), ["sandbox.no-direct-egress"]);
    assert.match(v6["sandbox.no-direct-egress"][0], /2606:4700/);
  });

  it("fails when an outside name resolves, including an exfiltration-style subdomain", async () => {
    const out = await failing({ resolve: async (name) => name.startsWith("c2VjcmV0.") });
    assert.deepEqual(Object.keys(out), ["sandbox.no-external-dns"]);
    assert.match(out["sandbox.no-external-dns"][0], /c2VjcmV0\.example\.com/);
  });

  it("fails when the proxy lets a host outside the allowlist through", async () => {
    const out = await failing({ proxyConnect: async () => 200 });
    assert.deepEqual(Object.keys(out), ["sandbox.allowlist"]);
    assert.match(out["sandbox.allowlist"][0], /CONNECT example\.com:443/);
  });

  it("fails when the proxy refuses the allowlist's first host, or does not answer", async () => {
    const out = await failing({
      proxyConnect: async (_p, target) => (target.startsWith("example") ? 403 : null),
    });
    assert.match(out["sandbox.allowlist"][0], /refused CONNECT api\.anthropic\.com:443.*no answer/);
  });

  it("passes with no proxy at all, saying that nothing leaves", async () => {
    const results = await runChecks(sandbox({ vars: {} }));
    const allowlist = results.find((r) => r.id === "sandbox.allowlist");
    assert.equal(allowlist.ok, true);
    assert.match(allowlist.notes[0], /nothing leaves/);
  });

  it("fails when a harness file or git's hooks and config are writable, skipping absent ones", async () => {
    const out = await failing({ canWrite: (path) => path.includes(".git/") || path.endsWith(".vscode") });
    assert.deepEqual(out["sandbox.harness-read-only"], [".git/hooks is writable", ".git/config is writable"]);
  });

  it("fails on each kind of credential in reach", async () => {
    const out = await failing({
      vars: {
        HTTPS_PROXY: "http://egress:3128",
        SSH_AUTH_SOCK: "/tmp/agent",
        GH_TOKEN: "x",
        AWS_ACCESS_KEY_ID: "x",
      },
      credentialFiles: ["/var/run/docker.sock"],
      sshKeys: ["/home/node/.ssh/id_ed25519"],
      credentialHelpers: ["store"],
    });
    assert.deepEqual(Object.keys(out), ["sandbox.no-credentials"]);
    assert.equal(out["sandbox.no-credentials"].length, 6);
  });

  it("fails when a human override variable is set, even empty", async () => {
    const out = await failing({ vars: { HTTPS_PROXY: "http://egress:3128", HARNESS_HUMAN: "" } });
    assert.deepEqual(out, { "sandbox.no-human-variable": ["HARNESS_HUMAN is set"] });
  });

  it("probes the allowlist's first host, a leading dot meaning the domain itself", () => {
    assert.equal(firstAllowedHost("# comment\n\n.npmjs.org # registry\napi.anthropic.com\n"), "npmjs.org");
    assert.equal(firstAllowedHost("# only comments\n"), null);
  });

  it("run for real outside a sandbox, exits 1 with a clear message", () => {
    const repo = makeRepo();
    try {
      // root, or a writable .git/hooks, or open egress: a test machine is never a sandbox
      const out = repo.node("sandbox-check.mjs");
      assert.equal(out.code, 1);
      assert.match(out.out, /Not a sandbox: \d of 7 checks failed/);
      assert.match(out.out, /\.git\/hooks is writable|runs as root/);
      const json = JSON.parse(repo.node("sandbox-check.mjs", ["--json"]).out);
      assert.equal(json.ok, false);
    } finally {
      repo.cleanup();
    }
  });
});
