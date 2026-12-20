// Risk tiers decide who reviews a change (ADR-0018): computed from zones, size, new dependencies and
// the plan line's declared risk, never by a model.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { baseConfig, line, makeRepo, planOf } from "./helpers.mjs";

let repo;
afterEach(() => repo?.cleanup());

const review = {
  zones: [{ name: "data", paths: ["**/migrations/**"], tier: "high" }],
  lowPaths: ["docs/**", "**/*.md"],
  maxChangedLines: 40,
  ignoreForSize: ["pnpm-lock.yaml", "docs/plan/**"],
};
const withReview = (plan) => makeRepo({ config: { ...baseConfig, review }, ...(plan ? { plan } : {}) });
const lines = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";

function staged(r) {
  r.git("add", "-A");
  const out = r.node("risk.mjs", ["--json"]);
  assert.equal(out.code, 0, out.out);
  return JSON.parse(out.out);
}

describe("risk.mjs", () => {
  it("rates a file in a high zone high, naming the zone", () => {
    repo = withReview();
    repo.write("db/migrations/001.sql", "create table t (id int);\n");
    const risk = staged(repo);
    assert.equal(risk.tier, "high");
    assert.deepEqual(risk.reasons, [
      { kind: "zone", text: 'zone "data": db/migrations/001.sql', path: "db/migrations/001.sql" },
    ]);
  });

  it("rates more than maxChangedLines high, not counting ignored files", () => {
    repo = withReview();
    repo.write("src/a.ts", lines(30));
    repo.write("pnpm-lock.yaml", lines(500));
    assert.equal(staged(repo).tier, "normal");
    repo.write("src/b.ts", lines(20));
    const risk = staged(repo);
    assert.equal(risk.tier, "high");
    assert.match(risk.reasons[0].text, /50 changed lines > maxChangedLines 40/);
  });

  it("rates docs only low, and a mix of low and normal files normal", () => {
    repo = withReview();
    repo.write("docs/guide.md", "# Guide\n");
    assert.equal(staged(repo).tier, "low");
    repo.write("src/a.ts", "export const a = 1;\n");
    assert.equal(staged(repo).tier, "normal");
  });

  it("rates a new dependency high", () => {
    repo = withReview();
    repo.write("package.json", { name: "p", devDependencies: { vitest: "5.1.1" } });
    assert.equal(repo.commit("chore: add package.json", { HARNESS_HUMAN: "1" }).code, 0);
    repo.write("package.json", { name: "p", devDependencies: { vitest: "5.2.0" } });
    assert.equal(staged(repo).tier, "normal", "a version change is not a new dependency");
    repo.write("package.json", {
      name: "p",
      dependencies: { zod: "4.1.0" },
      devDependencies: { vitest: "5.1.1" },
    });
    const risk = staged(repo);
    assert.equal(risk.tier, "high");
    assert.match(risk.reasons[0].text, /new dependency "zod"/);
  });

  it("lets a line's declared risk win over a low computed tier (ties go up)", () => {
    repo = withReview(planOf(line("M1.1", { risk: "high", status: "in_progress" }), line("M1.2")));
    repo.write("docs/guide.md", "# Guide\n");
    const risk = staged(repo);
    assert.equal(risk.tier, "high");
    assert.match(risk.reasons[0].text, /plan line M1\.1 declares "risk": "high"/);
  });

  it("rates a range as one change, and each commit with --per-commit", () => {
    repo = withReview(planOf(line("M1.1"), line("M1.2")));
    const start = repo.git("rev-parse", "HEAD");
    repo.write("docs/guide.md", "# Guide\n");
    assert.equal(repo.commit("docs: guide\n\nPlan: M1.1").code, 0);
    repo.write("db/migrations/001.sql", "create table t (id int);\n");
    assert.equal(repo.commit("fix: table\n\nPlan: M1.1", { HARNESS_HUMAN: "1" }).code, 0);
    const whole = JSON.parse(repo.node("risk.mjs", ["--range", `${start}..HEAD`, "--json"]).out);
    assert.equal(whole.tier, "high");
    const each = JSON.parse(
      repo.node("risk.mjs", ["--range", `${start}..HEAD`, "--per-commit", "--json"]).out,
    );
    assert.deepEqual(
      each.map((c) => [c.tier, c.line, c.subject]),
      [
        ["low", "M1.1", "docs: guide"],
        ["high", "M1.1", "fix: table"],
      ],
    );
    assert.match(
      repo.node("risk.mjs", ["--range", `${start}..HEAD`, "--per-commit"]).out,
      /high\s+\w{7}\s+\d+ lines\s+M1\.1\s+fix: table/,
    );
  });
});

describe("guard — high-risk changes", () => {
  it("refuses the agent's commit of a high change, and accepts it from the human", () => {
    repo = withReview();
    repo.write("db/migrations/001.sql", "create table t (id int);\n");
    const agent = repo.commit("fix: add the table\n\nPlan: M1.1");
    assert.notEqual(agent.code, 0);
    assert.match(agent.out, /high-risk change, zone "data": db\/migrations\/001\.sql/);
    const events = repo
      .read(repo.git("rev-parse", "--git-path", "common/harness/events.jsonl"))
      .trim()
      .split("\n");
    assert.deepEqual(JSON.parse(events.at(-1)).problems, [
      { rule: "guard.high-risk", path: "db/migrations/001.sql" },
    ]);
    const human = repo.run("git", ["commit", "-q", "-m", "fix: add the table\n\nPlan: M1.1"], {
      HARNESS_HUMAN: "1",
    });
    assert.equal(human.code, 0, human.out);
  });

  it("leaves normal and low changes to the agent", () => {
    repo = withReview();
    repo.write("docs/guide.md", "# Guide\n");
    assert.equal(repo.commit("docs: guide\n\nPlan: M1.1").code, 0);
    repo.write("src/a.ts", "export const a = 1;\n");
    assert.equal(repo.commit("fix: a\n\nPlan: M1.1").code, 0);
  });

  it("integrates a lane holding a human-applied high commit", () => {
    repo = makeRepo({
      config: { ...baseConfig, review },
      plan: planOf(
        line("M1.1", { status: "done" }),
        line("M1.2", { dependsOn: ["M1.1"], touches: ["db/**", "src/x/**"] }),
      ),
    });
    assert.equal(repo.node("lanes.mjs", ["start", "M1.2"]).code, 0);
    const lane = repo.at(`${repo.dir}-lanes-root/M1.2`);
    lane.write("db/migrations/001.sql", "create table t (id int);\n");
    lane.setStatus("M1.2", "done");
    assert.equal(lane.commit("feat(core): do M1.2\n\nWhy.\n\nPlan: M1.2", { HARNESS_HUMAN: "1" }).code, 0);
    const r = repo.node("lanes.mjs", ["finish", "M1.2"]);
    assert.equal(r.code, 0, r.out);
  });
});

describe("plan-check — risk", () => {
  it('accepts "risk": "high" and refuses any other value', () => {
    repo = makeRepo({ plan: planOf(line("M1.1", { risk: "high" }), line("M1.2")) });
    assert.equal(repo.node("plan-check.mjs").code, 0);
    const plan = JSON.parse(repo.read("docs/plan/plan.json"));
    plan.milestones[0].lines[0].risk = "low";
    repo.write("docs/plan/plan.json", plan);
    const r = repo.node("plan-check.mjs");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /"risk" can only be "high"/);
  });

  it("treats risk as human-owned: the agent cannot add it", () => {
    repo = makeRepo();
    const plan = JSON.parse(repo.read("docs/plan/plan.json"));
    plan.milestones[0].lines[1].risk = "high";
    repo.write("docs/plan/plan.json", plan);
    const r = repo.commit("docs: mark\n\nPlan: M1.1");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /plan structure changed/);
  });
});
