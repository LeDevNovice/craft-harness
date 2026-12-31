// What status.mjs says about the branch: each milestone has its own, merged after its checkpoint (#48).
import assert from "node:assert/strict";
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
