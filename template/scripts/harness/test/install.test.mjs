// The one-time setup, run in a throwaway repository: the skills link and the pnpm version.
import assert from "node:assert/strict";
import { chmodSync, lstatSync, readdirSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { makeRepo } from "./helpers.mjs";

const windows = process.platform === "win32";

let repo;
afterEach(() => repo?.cleanup());

/** A repository with the Claude Code adapter, its skills link lost by a checkout without symlinks. */
function lostLink() {
  const r = makeRepo();
  r.write("CLAUDE.md", "@AGENTS.md\n");
  r.write(".claude/settings.json", {});
  r.write(".agents/skills/decide/SKILL.md", "# Decide\n");
  r.write(".claude/skills", "../.agents/skills");
  return r;
}

/** What a human commits after the setup is the link itself, never the text file or a copy of the skills. */
function assertCommittedAsLink(r) {
  const commit = r.commit("chore: add the agent harness", { HARNESS_HUMAN: "1" });
  assert.equal(commit.code, 0, commit.out);
  assert.match(r.git("ls-files", "-s", ".claude/skills"), /^120000 \S+ 0\t\.claude\/skills$/);
  assert.equal(r.git("show", "HEAD:.claude/skills"), "../.agents/skills");
  assert.equal(r.git("status", "--porcelain"), "");
}

const linked = (r) => lstatSync(join(r.dir, ".claude/skills")).isSymbolicLink();

// Windows without developer mode: only junctions can be created.
const JUNCTIONS_ONLY = {
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(
    `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
     const real = fs.symlinkSync;
     fs.symlinkSync = (target, path, type) => {
       if (type !== "junction") throw Object.assign(new Error("not permitted"), { code: "EPERM" });
       return real(target, path, type);
     };
     syncBuiltinESMExports();`,
  )}`,
};

describe("skills link", () => {
  it("is repaired when the checkout left a text file, or nothing", () => {
    repo = lostLink();
    for (const state of ["text file", "missing"]) {
      if (state === "missing") repo.rm(".claude/skills");
      const r = repo.node("install.mjs");
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /✔ \.claude\/skills → \.agents\/skills/, state);
      assert.ok(linked(repo), state);
      assert.deepEqual(readdirSync(join(repo.dir, ".claude/skills")), ["decide"], state);
    }
    assert.doesNotMatch(repo.node("install.mjs").out, /skills/, "a good link is left alone");
    assertCommittedAsLink(repo);
  });

  it("stays a link in git when only a junction can be created", () => {
    repo = lostLink();
    const r = repo.node("install.mjs", [], JUNCTIONS_ONLY);
    assert.match(r.out, /✔ \.claude\/skills → \.agents\/skills/);
    assert.deepEqual(readdirSync(join(repo.dir, ".claude/skills")), ["decide"]);
    assertCommittedAsLink(repo);
  });

  it("leaves a real folder alone, and does nothing without the Claude Code adapter", () => {
    repo = lostLink();
    repo.rm(".claude/skills");
    repo.write(".claude/skills/own/SKILL.md", "# Own\n");
    assert.equal(repo.node("install.mjs").code, 0);
    assert.ok(!linked(repo));
    repo.rm(".claude/skills");
    repo.rm("CLAUDE.md");
    assert.equal(repo.node("install.mjs").code, 0);
    assert.ok(!readdirSync(join(repo.dir, ".claude")).includes("skills"));
  });

  it("turns verify red while it is lost, and green once repaired", () => {
    repo = lostLink();
    for (const state of ["text file", "missing", "dangling"]) {
      if (state !== "text file") repo.rm(".claude/skills");
      if (state === "dangling") symlinkSync("../nowhere", join(repo.dir, ".claude/skills"), "junction");
      const red = repo.node("verify.mjs");
      assert.notEqual(red.code, 0, state);
      assert.match(red.out, /✖ skills link/, state);
      assert.match(red.out, /The human runs: node scripts\/harness\/install\.mjs/, state);
    }
    repo.rm(".claude/skills");
    repo.node("install.mjs");
    const green = repo.node("verify.mjs");
    assert.equal(green.code, 0, green.out);
    assert.match(green.out, /✔ skills link/);
  });
});

describe("pnpm version", () => {
  /** Runs install.mjs with a pnpm that prints this text and exits with this code. */
  function installWith(text, code = 0, manifest = { packageManager: "pnpm@12.18.0" }) {
    repo?.cleanup();
    repo = makeRepo();
    repo.write("package.json", manifest);
    repo.write("bin/pnpm.cmd", `@echo ${text}\r\n@exit /b ${code}\r\n`);
    repo.write("bin/pnpm", `#!/bin/sh\necho '${text}'\nexit ${code}\n`);
    if (!windows) chmodSync(join(repo.dir, "bin/pnpm"), 0o755);
    const name = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH");
    return repo.node("install.mjs", [], {
      [name]: `${join(repo.dir, "bin")}${delimiter}${process.env[name]}`,
    });
  }

  it("refuses a pnpm older than 10.5 and prints the command that installs the right one", () => {
    for (const [text, code, named] of [
      ["9.4.0", 0, "pnpm 9.4.0"],
      ["10.4.1", 0, "pnpm 10.4.1"],
      [" ERROR  packages field missing or empty", 1, "this pnpm"],
    ]) {
      const r = installWith(text, code);
      assert.equal(r.code, 1, text);
      assert.ok(r.out.includes(`✖ ${named} is too old: the project needs pnpm 10.5 or later`), r.out);
      assert.match(r.out, /Run: npm install -g pnpm@12\.18\.0$/m);
      assert.doesNotMatch(r.out, /Next:/);
    }
  });

  it("accepts pnpm 10.5 and later, which switch to the version of the project", () => {
    for (const version of ["10.5.0", "10.28.0", "11.29.1", "12.18.0", "13.0.0-alpha.0"]) {
      const r = installWith(version);
      assert.equal(r.code, 0, `${version}\n${r.out}`);
      assert.doesNotMatch(r.out, /pnpm/, version);
    }
  });

  it("only says so when the version cannot be read", () => {
    const r = installWith("no network", 1);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /could not read the pnpm version \(no network\).*npm install -g pnpm@12\.18\.0/);
  });

  it("does not check pnpm in a project that does not use it", () => {
    for (const manifest of [{}, { packageManager: "yarn@4.9.1" }]) {
      const r = installWith("9.4.0", 0, manifest);
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.out, /pnpm/);
    }
  });
});
