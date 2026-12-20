// A comment that disables a mutant hides a missing test, as `.skip` hides a failing one: only the
// human adds one, for an equivalent mutant, with its reason.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { makeRepo } from "./helpers.mjs";

let repo;
afterEach(() => repo?.cleanup());

const domain = "src/modules/score/domain/total.ts";
const code = "export const isNegative = (total: number): boolean => total < 0;\n";
const disabled = `// Stryker disable next-line EqualityOperator: < and <= agree on integers below zero\n${code}`;
const journal = (r) =>
  r
    .read(r.git("rev-parse", "--git-path", "common/harness/events.jsonl"))
    .trim()
    .split("\n")
    .map(JSON.parse);

describe("guard — mutant suppressions", () => {
  it("refuses a `Stryker disable` comment the agent adds to source code", () => {
    repo = makeRepo();
    repo.write(domain, disabled);
    const r = repo.commit("refactor: tidy\n\nPlan: M1.1a");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /mutant suppression added → "\/\/ Stryker disable next-line EqualityOperator/);
    assert.deepEqual(journal(repo).at(-1).problems, [{ rule: "guard.mutant-disabled", path: domain }]);
  });

  it("accepts it with HARNESS_ALLOW_TEST_CHANGE=1, and records the override", () => {
    repo = makeRepo();
    repo.write(domain, disabled);
    const r = repo.commit("refactor: tidy\n\nPlan: M1.1a", { HARNESS_ALLOW_TEST_CHANGE: "1" });
    assert.equal(r.code, 0, r.out);
    const last = journal(repo).at(-1);
    assert.equal(last.event, "override");
    assert.deepEqual(last.problems, [{ rule: "guard.mutant-disabled", path: domain }]);
  });

  it("accepts removing a suppression", () => {
    repo = makeRepo();
    repo.write(domain, disabled);
    assert.equal(repo.commit("refactor: tidy\n\nPlan: M1.1a", { HARNESS_ALLOW_TEST_CHANGE: "1" }).code, 0);
    repo.write(domain, code);
    const r = repo.commit("refactor: tidy again\n\nPlan: M1.1a");
    assert.equal(r.code, 0, r.out);
  });

  it("leaves owned files to the ownership rule", () => {
    repo = makeRepo();
    repo.write("docs/specs/technical.md", "Equivalent mutants: `// Stryker disable` with a reason.\n");
    const r = repo.commit("docs: explain suppressions\n\nPlan: M1.1", { HARNESS_HUMAN: "1" });
    assert.equal(r.code, 0, r.out);
  });
});
