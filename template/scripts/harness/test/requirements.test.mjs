// A delivered requirement that changes (#53): its old tests must not pass for tests of the new rule.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { line, makeRepo, planOf } from "./helpers.mjs";

const TEST = "src/fervour.test.ts";
const OLD = "- **REQ-01** The game shall hide the fervour.\n- **REQ-02** Another rule.\n";
const NEW = OLD.replace("hide", "show");

let repo;
afterEach(() => repo?.cleanup());

/** Setup commits: what is under test is the state they leave, not the hooks. */
function commit(...messages) {
  repo.git("add", "-A");
  repo.git("commit", "-q", "--no-verify", "--allow-empty", ...messages.flatMap((m) => ["-m", m]));
}

/** M1.1 is done with a test of REQ-01; `lines` come next. */
function delivered(...next) {
  repo?.cleanup();
  const first = line("M1.1", { content: "implements REQ-01" });
  repo = makeRepo({ requirements: OLD, plan: planOf(first, line("M1.3")) });
  repo.write(TEST, 'it("REQ-01 — hides the fervour", () => {});\nit("REQ-02 — another", () => {});\n');
  repo.write("docs/plan/plan.json", planOf({ ...first, status: "done" }, ...next));
  commit("feat(core): do M1.1");
}

const check = () => repo.node("requirements-check.mjs");
const WARNING = /⚠ REQ-01 changed after the tests that name it \(src\/fervour\.test\.ts\)/;

function assertQuiet() {
  const r = check();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /⚠/);
}

function assertWarns(more = WARNING) {
  const r = check();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, WARNING);
  assert.match(r.out, more);
}

describe("requirements-check — a delivered requirement that changed", () => {
  it("warns from the moment the text changes until the tests that name it do", () => {
    delivered();
    assertQuiet();
    repo.write("docs/requirements.md", NEW);
    assertWarns(/"changes": \["REQ-01"\]/);
    commit("docs: show the fervour");
    assertWarns();
    repo.write("src/other.test.ts", 'it("REQ-02 — another rule", () => {});\n');
    commit("test: another rule");
    assertWarns();
    repo.write(TEST, 'it("REQ-01 — shows the fervour", () => {});\n');
    assertQuiet();
    commit("feat(core): show the fervour");
    assertQuiet();
  });

  it("does not warn for formatting, for a text that came back, or for a requirement no line delivered", () => {
    delivered();
    repo.write("docs/requirements.md", OLD.replace("shall hide the", "shall `hide`\n  the"));
    commit("docs: wrap");
    assertQuiet();
    repo.write("docs/requirements.md", NEW);
    commit("docs: show the fervour");
    repo.write("docs/requirements.md", OLD.replace("Another", "A different"));
    commit("docs: hide it after all");
    assertQuiet();
  });

  it("accepts the same rule in other words, for that text only", () => {
    delivered();
    repo.write("docs/requirements.md", OLD.replace("hide the fervour", "keep the fervour hidden"));
    commit("docs: reword", "Same-rule: REQ-01");
    assertQuiet();
    repo.write("docs/requirements.md", NEW);
    commit("docs: show the fervour");
    assertWarns();
  });

  it("refuses to finish the line that changes the requirement while its old tests are untouched", () => {
    delivered(line("M1.2", { content: "show the fervour", changes: ["REQ-01"] }));
    repo.write("docs/requirements.md", NEW);
    commit("docs: show the fervour");
    assertWarns(/: M1\.2 rewrites them/);
    repo.setStatus("M1.2", "done");
    const refused = check();
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /REQ-01 changed after .*, and M1\.2 changes it: rewrite them for the new rule/);
    repo.write(TEST, 'it("REQ-01 — shows the fervour", () => {});\n');
    assertQuiet();
    commit("feat(core): do M1.2");
    assertQuiet();
    // Changed again later: M1.2 is history, and stays green.
    repo.write("docs/requirements.md", OLD);
    commit("docs: hide it after all");
    assertWarns(/"changes": \["REQ-01"\]/);
  });

  it("wants a list of requirement ids in `changes`, and shows it to the session and the reviewer", () => {
    for (const changes of ["REQ-01", ["fervour"], ["REQ-01 to REQ-02"]]) {
      delivered(line("M1.2", { changes }));
      const r = repo.node("plan-check.mjs");
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /M1\.2: "changes" must be a list of requirement ids/);
    }
    delivered(line("M1.2", { changes: ["REQ-01"] }));
    assert.equal(repo.node("plan-check.mjs").code, 0);
    assert.match(repo.node("status.mjs", ["--no-check"]).out, /changes: +REQ-01 — rewrite the tests/);
    repo.write("src/fervour.ts", "export const shown = true;\n");
    repo.git("add", "-A");
    const { out } = repo.node("review-prompt.mjs", ["--line", "M1.2"]);
    assert.match(out, /- changes the delivered requirement\(s\) REQ-01: their tests are to be rewritten/);
    assert.match(out, /\*\*REQ-01\*\* The game shall hide the fervour\./);
  });
});

describe("review-prompt — the preparatory refactor of a line", () => {
  it("shows the refactor commits of the line, oldest first, apart from the staged diff", () => {
    delivered(line("M1.2"), line("M1.20"));
    for (const [name, trailer] of [
      ["first", "M1.2a"],
      ["second", "M1.2a"],
      ["stranger", "M1.20a"],
    ]) {
      repo.write(`src/${name}.ts`, `export const ${name} = 1;\n`);
      commit(`refactor: prepare ${name}`, `Plan: ${trailer}`);
    }
    repo.write("src/feature.ts", "export const feature = 1;\n");
    repo.git("add", "-A");
    const { code, out } = repo.node("review-prompt.mjs", ["--line", "M1.2"]);
    assert.equal(code, 0, out);
    assert.match(
      out,
      /# Preparatory refactor, already committed: \w+ refactor: prepare first\n[\s\S]*\+export const first[\s\S]*# Preparatory refactor, already committed: \w+ refactor: prepare second\n[\s\S]*\+export const second[\s\S]*# Diff under review\n[\s\S]*\+export const feature/,
    );
    assert.doesNotMatch(out, /stranger/);
    assert.doesNotMatch(out.split("# Diff under review")[1], /first|second/);
  });

  it("does not repeat them for a range, and adds nothing to a line without one", () => {
    delivered(line("M1.2"));
    repo.write("src/first.ts", "export const first = 1;\n");
    repo.git("add", "-A");
    assert.doesNotMatch(repo.node("review-prompt.mjs", ["--line", "M1.2"]).out, /# Preparatory refactor/);
    commit("refactor: prepare first", "Plan: M1.2a");
    const { out } = repo.node("review-prompt.mjs", ["--line", "M1.2", "--range", "HEAD~1..HEAD"]);
    assert.match(out, /\+export const first/);
    assert.doesNotMatch(out, /# Preparatory refactor/);
  });
});
