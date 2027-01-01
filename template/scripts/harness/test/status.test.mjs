// What status.mjs says about the branch: each milestone has its own, merged after its checkpoint (#48),
// and CI must have run on it (#52).
import assert from "node:assert/strict";
import { copyFileSync, linkSync, mkdirSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { line, makeRepo, planOf } from "./helpers.mjs";

let repo;
afterEach(() => repo?.cleanup());

const status = () => {
  const r = repo.node("status.mjs", ["--no-check"]);
  assert.equal(r.code, 0, r.out);
  return r.out;
};
const WARNING = /DEFAULT BRANCH/;

describe("status — the default branch", () => {
  it("warns when an ordinary line is next, with the command that creates the milestone's branch", () => {
    repo = makeRepo();
    assert.match(status(), /⚠ DEFAULT BRANCH: M1\.1 .* the human runs: git switch -c milestone\/m1$/m);
    repo.setStatus("M1.1", "in_progress");
    assert.match(status(), /⚠ DEFAULT BRANCH: M1\.1 /);
    repo.git("branch", "milestone/m1");
    assert.match(status(), /the human runs: git switch milestone\/m1$/m);
  });

  it("does not warn on a milestone, run or lane branch, nor on a detached HEAD", () => {
    repo = makeRepo();
    for (const branch of ["milestone/m1", "run/2026-12-31T22-00", "lane/M1.1"]) {
      repo.git("switch", "-q", "-c", branch);
      assert.doesNotMatch(status(), WARNING, branch);
    }
    repo.git("switch", "-q", "--detach");
    assert.doesNotMatch(status(), WARNING);
  });

  it("does not warn before a human checkpoint", () => {
    repo = makeRepo({ plan: planOf(line("M1.1", { humanGate: "A" }), line("M1.2")) });
    const out = status();
    assert.match(out, /HUMAN CHECKPOINT A/);
    assert.doesNotMatch(out, WARNING);
  });

  it("does not warn when no line can start", () => {
    for (const state of ["done", "blocked"]) {
      repo?.cleanup();
      repo = makeRepo({ plan: planOf(line("M1.1", { status: state })) });
      assert.doesNotMatch(status(), WARNING, state);
    }
  });

  it("takes the default branch from the remote when git knows it", () => {
    repo = makeRepo();
    repo.git("switch", "-q", "-c", "trunk");
    assert.doesNotMatch(status(), WARNING);
    repo.git("update-ref", "refs/remotes/origin/trunk", "HEAD");
    repo.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    assert.match(status(), WARNING);
    repo.git("switch", "-q", "main");
    assert.doesNotMatch(status(), WARNING);
  });
});

describe("status — CI on GitHub", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const run = (fields) => ({ total_count: 1, workflow_runs: [{ head_sha: sha, ...fields }] });

  /** A project with CI, its branch pushed to GitHub as far as git knows. */
  function pushed(url = "https://github.com/acme/demo.git") {
    repo?.cleanup();
    repo = makeRepo();
    repo.write(".github/workflows/ci.yml", "name: ci\n");
    repo.git("switch", "-q", "-c", "milestone/m1");
    repo.git("remote", "add", "origin", url);
    repo.git("update-ref", "refs/remotes/origin/milestone/m1", "HEAD");
  }

  /**
   * status.mjs with a `gh` that answers from this table, path → JSON or HTTP status, and logs each path.
   * That `gh` is Node under another name: `gh api <path>` runs the file `api`, on Windows too.
   */
  function statusWith(answers, args = []) {
    const bin = join(repo.dir, "bin");
    const gh = join(bin, process.platform === "win32" ? "gh.exe" : "gh");
    repo.rm("bin");
    repo.rm("asked.txt");
    mkdirSync(bin);
    if (process.platform !== "win32") symlinkSync(process.execPath, gh);
    else
      try {
        linkSync(process.execPath, gh);
      } catch {
        copyFileSync(process.execPath, gh);
      }
    repo.write(
      "api",
      `const path = process.argv[2];
require("node:fs").appendFileSync("asked.txt", path + "\\n");
const answer = ${JSON.stringify(answers)}[path.replace("repos/acme/demo/actions/", "")] ?? 404;
if (typeof answer === "number") {
  console.error("gh: refused (HTTP " + answer + ")");
  process.exitCode = 1;
} else console.log(JSON.stringify(answer));
`,
    );
    const name = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH");
    const r = repo.node("status.mjs", args, { [name]: `${bin}${delimiter}${process.env[name]}` });
    assert.equal(r.code, 0, r.out);
    return r.out;
  }
  const RUNS = "workflows/ci.yml/runs?branch=milestone%2Fm1&per_page=1";

  it("warns when CI never ran on the pushed branch, or when GitHub does not know the workflow", () => {
    for (const url of ["https://github.com/acme/demo.git", "git@github.com:acme/demo.git"]) {
      pushed(url);
      const out = statusWith({ [RUNS]: { total_count: 0, workflow_runs: [] } });
      assert.match(out, /⚠ NO CI RUN: ci\.yml never ran on milestone\/m1, .*First CI run/);
    }
    assert.match(
      statusWith({ workflows: { total_count: 0, workflows: [] } }),
      /⚠ NO CI RUN: GitHub does not know the workflow ci\.yml/,
    );
  });

  it("gives the result of the last run", () => {
    pushed();
    for (const [fields, said] of [
      [{ status: "completed", conclusion: "success" }, "success"],
      [{ status: "completed", conclusion: "failure" }, "failure"],
      [{ status: "in_progress", conclusion: null }, "in_progress"],
    ]) {
      const out = statusWith({ [RUNS]: run(fields) });
      assert.ok(out.includes(`CI, last run on milestone/m1: ${said} (0123456)`), out);
      assert.doesNotMatch(out, /NO CI RUN/);
    }
  });

  it("says nothing when GitHub gives no answer", () => {
    pushed();
    for (const answers of [{}, { [RUNS]: 403 }, { [RUNS]: 401 }, { [RUNS]: 502 }])
      assert.doesNotMatch(statusWith(answers), /NO CI RUN|CI, last run/);
  });

  it("asks nothing for --no-check, a branch that is not pushed, another host or a project without CI", () => {
    const none = { [RUNS]: { total_count: 0, workflow_runs: [] } };
    const silent = (args) => {
      assert.doesNotMatch(statusWith(none, args), /NO CI RUN/);
      assert.throws(() => repo.read("asked.txt"), /ENOENT/);
    };
    pushed();
    silent(["--no-check"]);
    repo.git("switch", "-q", "-c", "milestone/m2");
    silent();
    pushed("https://gitlab.com/acme/demo.git");
    silent();
    pushed();
    repo.rm(".github/workflows/ci.yml");
    silent();
  });
});
