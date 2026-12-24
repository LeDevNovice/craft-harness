// The event journal: what each gate records on a refusal or a human override, and how it is read.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { baseConfig, line, makeRepo, planOf } from "./helpers.mjs";

let repo;
afterEach(() => repo?.cleanup());

const journalOf = (r) => join(r.dir, r.git("rev-parse", "--git-path", "common/harness/events.jsonl"));
function events(r) {
  try {
    return readFileSync(journalOf(r), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  } catch {
    return [];
  }
}
const rulesOf = (event) => event.problems.map((p) => p.rule);

/** Runs `act` and returns the events it added to the journal. */
function recorded(r, act) {
  const before = events(r).length;
  const result = act();
  return { result, added: events(r).slice(before) };
}

function completeLine(r, id, env = {}) {
  r.setStatus(id, "done");
  r.write(`src/${id}.ts`, `export const x = "${id}";\n`);
  return r.commit(`feat(core): do ${id}\n\nWhy.\n\nPlan: ${id}`, env);
}

const hookPayload = (command, extra = {}) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, ...extra });

describe("event journal — refusals", () => {
  it("records one refusal per refused run, with the rule id of each problem", () => {
    // Each scenario starts from a fresh repository and must be refused for the named rule.
    const scenarios = [
      [
        "guard",
        "guard.owned-file",
        (r) => (r.write("docs/specs/product.md", "x\n"), r.commit("docs: x\n\nPlan: M1.1")),
      ],
      [
        "guard",
        "guard.test-file-deleted",
        (r) => (r.rm("src/smoke.test.ts"), r.commit("test: x\n\nPlan: M1.1")),
      ],
      [
        "guard",
        "guard.test-skipped",
        (r) => (
          r.write("src/smoke.test.ts", 'it.skip("smoke", () => {});\n'),
          r.commit("test: x\n\nPlan: M1.1")
        ),
      ],
      [
        "guard",
        "guard.threshold-changed",
        (r) => {
          r.write("tsconfig.json", '{ "strict": true }\n');
          assert.equal(r.commit("fix: add tsconfig\n\nPlan: M1.1").code, 0);
          r.write("tsconfig.json", "{}\n");
          return r.commit("test: relax\n\nPlan: M1.1");
        },
      ],
      [
        "guard",
        "guard.requirement-tests-removed",
        (r) => {
          r.write("src/rule.test.ts", 'it("REQ-01 holds", () => {});\n');
          r.commit("test: name REQ-01\n\nPlan: M1.1");
          r.write("src/rule.test.ts", 'it("holds", () => {});\n');
          return r.commit("test: rename\n\nPlan: M1.1");
        },
      ],
      [
        "commit-msg",
        "commit.header",
        (r) => (r.write("src/a.ts", "x\n"), r.commit("Added stuff\n\nPlan: M1.1")),
      ],
      ["commit-msg", "commit.trailer-missing", (r) => (r.write("src/a.ts", "x\n"), r.commit("fix: x"))],
      [
        "commit-msg",
        "commit.trailer-unknown-line",
        (r) => (r.write("src/a.ts", "x\n"), r.commit("fix: x\n\nPlan: M9.9")),
      ],
      [
        "commit-msg",
        "commit.must-complete",
        (r) => (r.write("src/a.ts", "x\n"), r.commit("feat(core): x\n\nPlan: M1.1")),
      ],
      [
        "commit-msg",
        "commit.message-not-planned",
        (r) => (r.setStatus("M1.1", "done"), r.commit("feat(core): something else\n\nPlan: M1.1")),
      ],
      [
        "commit-msg",
        "commit.trailer-mismatch",
        (r) => (r.setStatus("M1.1", "done"), r.commit("feat(core): do M1.1\n\nPlan: M1.2")),
      ],
      [
        "commit-msg",
        "commit.refactor-suffix",
        (r) => (r.write("src/a.ts", "x\n"), r.commit("feat(core): x\n\nPlan: M1.1a")),
      ],
      [
        "plan-check",
        "plan.structural-edit",
        (r) => {
          const plan = JSON.parse(r.read("docs/plan/plan.json"));
          plan.milestones[0].lines[0].content = "changed";
          r.write("docs/plan/plan.json", plan);
          return r.commit("docs: x\n\nPlan: M1.1");
        },
      ],
      [
        "plan-check",
        "plan.dependency",
        (r) => (r.setStatus("M1.2", "in_progress"), r.node("plan-check.mjs")),
      ],
      [
        "plan-check",
        "plan.requirement-range",
        (r) => {
          const plan = JSON.parse(r.read("docs/plan/plan.json"));
          plan.milestones[0].lines[0].content = "REQ-01 to REQ-02";
          r.write("docs/plan/plan.json", plan);
          return r.node("plan-check.mjs");
        },
      ],
      ["plan-check", "plan.structure", (r) => (r.setStatus("M1.1", "unknown"), r.node("plan-check.mjs"))],
      [
        "requirements-check",
        "requirements.untested-id",
        (r) => {
          const plan = JSON.parse(r.read("docs/plan/plan.json"));
          plan.milestones[0].lines[0].content = "REQ-01";
          plan.milestones[0].lines[0].status = "done";
          r.write("docs/plan/plan.json", plan);
          return r.node("requirements-check.mjs");
        },
      ],
      [
        "requirements-check",
        "requirements.undefined-id",
        (r) => {
          const plan = JSON.parse(r.read("docs/plan/plan.json"));
          plan.milestones[0].lines[0].content = "REQ-77";
          plan.milestones[0].lines[0].status = "done";
          r.write("docs/plan/plan.json", plan);
          return r.node("requirements-check.mjs");
        },
      ],
      [
        "agent-hook",
        "hook.bypass-hooks",
        (r) => r.node("agent-hook.mjs", [], {}, hookPayload("git commit -n -m x")),
      ],
      [
        "agent-hook",
        "hook.shell-write-owned",
        (r) => r.node("agent-hook.mjs", [], {}, hookPayload("echo x > AGENTS.md")),
      ],
      [
        "agent-hook",
        "hook.owned-file",
        (r) =>
          r.node(
            "agent-hook.mjs",
            [],
            {},
            JSON.stringify({
              hook_event_name: "PreToolUse",
              tool_name: "Edit",
              tool_input: { file_path: "AGENTS.md" },
            }),
          ),
      ],
      [
        "agent-hook",
        "hook.forbidden-command",
        (r) => r.node("agent-hook.mjs", [], {}, hookPayload("npm run deploy")),
      ],
    ];
    for (const [gate, rule, act] of scenarios) {
      repo = makeRepo();
      const { result, added } = recorded(repo, () => act(repo));
      assert.notEqual(result.code, 0, `${rule} should be refused`);
      const refusals = added.filter((e) => e.event === "refusal");
      assert.equal(refusals.length, 1, `${rule}: one refusal event, got ${JSON.stringify(added)}`);
      assert.equal(refusals[0].gate, gate, rule);
      assert.ok(rulesOf(refusals[0]).includes(rule), `${rule} in ${JSON.stringify(refusals[0])}`);
      repo.cleanup();
    }
    repo = null;
  });

  it("records the schema fields: version, time, plan line, branch, head, actor, session, origin", () => {
    repo = makeRepo();
    repo.setStatus("M1.1", "in_progress");
    repo.write("docs/specs/product.md", "x\n");
    const { added } = recorded(repo, () => repo.commit("docs: x\n\nPlan: M1.1"));
    const [event] = added;
    assert.equal(event.v, 1);
    assert.match(event.ts, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(event.problems, [{ rule: "guard.owned-file", path: "docs/specs/product.md" }]);
    assert.equal(event.line, "M1.1");
    assert.equal(event.branch, "main");
    assert.equal(event.head, repo.git("rev-parse", "--short", "HEAD"));
    assert.equal(event.actor, "unknown");
    assert.equal(event.session, null);
    assert.equal(event.via, "pre-commit");
  });

  it("names the agent from its environment or its hook payload, never claims a human", () => {
    repo = makeRepo();
    repo.write("docs/specs/product.md", "x\n");
    repo.git("add", "-A");
    const viaEnv = recorded(repo, () =>
      repo.run("git", ["commit", "-q", "-m", "docs: x\n\nPlan: M1.1"], { CODEX_THREAD_ID: "thread-1" }),
    ).added[0];
    assert.equal(viaEnv.actor, "codex");
    assert.equal(viaEnv.session, "thread-1");
    const viaPayload = recorded(repo, () =>
      repo.node("agent-hook.mjs", [], {}, hookPayload("git commit -n -m x", { session_id: "s-42" })),
    ).added[0];
    assert.equal(viaPayload.session, "s-42");
    assert.equal(viaPayload.via, "hook");
    const gemini = recorded(repo, () =>
      repo.node(
        "agent-hook.mjs",
        [],
        {},
        JSON.stringify({
          hook_event_name: "BeforeTool",
          tool_name: "run_shell_command",
          tool_input: { command: "git commit -n" },
        }),
      ),
    ).added[0];
    assert.equal(gemini.actor, "gemini-cli");
  });

  it("tells a refusal seen in verify from one at commit time", () => {
    repo = makeRepo();
    repo.write("docs/specs/product.md", "x\n");
    repo.git("add", "-A");
    const { added } = recorded(repo, () => repo.node("verify.mjs"));
    assert.deepEqual(
      added.map((e) => [e.gate, e.via]),
      [["guard", "verify"]],
    );
  });

  it("never records command text, messages or diff lines", () => {
    repo = makeRepo();
    const secret = "sk-test-0123456789abcdef";
    const { added } = recorded(repo, () => {
      repo.node("agent-hook.mjs", [], {}, hookPayload(`API_KEY=${secret} git commit --no-verify -m x`));
      repo.write("src/smoke.test.ts", `it.skip("${secret}", () => {});\n`);
      return repo.commit(`test: ${secret}\n\nPlan: M1.1`);
    });
    const raw = readFileSync(journalOf(repo), "utf8");
    assert.equal(added.length, 2);
    assert.doesNotMatch(raw, new RegExp(secret));
  });

  it("keeps at most 20 problems per event and counts the rest", () => {
    repo = makeRepo();
    for (let i = 0; i < 25; i++) repo.write(`docs/specs/s${i}.md`, "x\n");
    const { added } = recorded(repo, () => repo.commit("docs: x\n\nPlan: M1.1"));
    assert.equal(added[0].problems.length, 20);
    assert.equal(added[0].dropped, 5);
  });
});

describe("event journal — overrides", () => {
  it("records the problems each human variable lifted, and the gate passes", () => {
    const cases = [
      [
        "HARNESS_HUMAN",
        { HARNESS_HUMAN: "1" },
        (r) => r.write("docs/specs/product.md", "x\n"),
        "docs: x\n\nPlan: M1.1",
        [["guard", "guard.owned-file"]],
      ],
      [
        "HARNESS_HUMAN without trailer",
        { HARNESS_HUMAN: "1" },
        (r) => r.write("src/a.ts", "x\n"),
        "chore: by hand",
        [["commit-msg", "commit.trailer-missing"]],
      ],
      [
        "HARNESS_ALLOW_TEST_CHANGE",
        { HARNESS_ALLOW_TEST_CHANGE: "1" },
        (r) => r.write("src/smoke.test.ts", 'it.skip("smoke", () => {});\n'),
        "test: skip\n\nPlan: M1.1",
        [["guard", "guard.test-skipped"]],
      ],
      [
        "HARNESS_PLAN_EDIT",
        { HARNESS_PLAN_EDIT: "1", HARNESS_HUMAN: "1" },
        (r) => {
          const plan = JSON.parse(r.read("docs/plan/plan.json"));
          plan.milestones[0].lines.push(line("M1.3"));
          r.write("docs/plan/plan.json", plan);
        },
        "docs: add M1.3\n\nPlan: M1.1",
        [["plan-check", "plan.structural-edit"]],
      ],
    ];
    for (const [name, env, edit, message, expected] of cases) {
      repo = makeRepo();
      edit(repo);
      const { result, added } = recorded(repo, () => repo.commit(message, env));
      assert.equal(result.code, 0, `${name}\n${result.out}`);
      assert.deepEqual(
        added.map((e) => [e.event, e.gate, ...rulesOf(e)]),
        expected.map(([gate, rule]) => ["override", gate, rule]),
        name,
      );
      repo.cleanup();
    }
    repo = null;
  });

  it("records the checkpoint a human closes with HARNESS_HUMAN_GATE", () => {
    repo = makeRepo({ plan: planOf(line("M1.1", { status: "done" }), line("M1.2", { humanGate: "A" })) });
    repo.setStatus("M1.2", "done");
    const { result, added } = recorded(repo, () =>
      repo.commit("feat(core): do M1.2\n\nWhy.\n\nPlan: M1.2", { HARNESS_HUMAN_GATE: "A" }),
    );
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(
      added.map((e) => [e.event, e.gate, ...rulesOf(e)]),
      [["override", "plan-check", "plan.human-gate"]],
    );
  });

  it("records nothing when a human variable lifts nothing", () => {
    repo = makeRepo();
    const { result, added } = recorded(repo, () => completeLine(repo, "M1.1", { HARNESS_HUMAN: "1" }));
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(added, []);
  });
});

describe("event journal — storage", () => {
  it("collects lane events in the main repository's journal, which outlives the lane", () => {
    repo = makeRepo({
      plan: planOf(
        line("M1.1", { status: "done" }),
        line("M1.2", { dependsOn: ["M1.1"], touches: ["src/x/**"] }),
      ),
    });
    assert.equal(repo.node("lanes.mjs", ["start", "M1.2"]).code, 0);
    const lane = repo.at(`${repo.dir}-lanes-root/M1.2`);
    lane.write("docs/specs/product.md", "changed in the lane\n");
    assert.notEqual(lane.commit("docs: x\n\nPlan: M1.2").code, 0);
    lane.git("checkout", "HEAD", "--", "docs/specs/product.md");
    lane.setStatus("M1.2", "done");
    lane.write("src/x/index.ts", "export {};\n");
    assert.equal(lane.commit("feat(core): do M1.2\n\nWhy.\n\nPlan: M1.2").code, 0);
    assert.equal(repo.node("lanes.mjs", ["finish", "M1.2"]).code, 0);
    const all = events(repo);
    assert.equal(all.length, 1, JSON.stringify(all));
    const [event] = all;
    assert.equal(event.branch, "lane/M1.2");
    assert.equal(event.line, "M1.2");
  });

  it("keeps every gate's exit code and output when the journal cannot be written", () => {
    const refusedRun = (r) => {
      r.write("docs/specs/product.md", "x\n");
      r.git("add", "-A");
      return [
        r.node("guard.mjs"),
        r.node("agent-hook.mjs", [], {}, hookPayload("git commit -n -m x")),
        r.run("git", ["commit", "-q", "-m", "Added stuff"]),
      ];
    };
    repo = makeRepo({ config: { ...baseConfig, events: { enabled: false } } });
    const reference = refusedRun(repo);
    repo.cleanup();
    repo = makeRepo();
    rmSync(journalOf(repo), { force: true });
    mkdirSync(journalOf(repo), { recursive: true }); // a directory where the file should be
    const broken = refusedRun(repo);
    assert.deepEqual(broken, reference);
    assert.ok(reference.every((r) => r.code !== 0));
  });

  it("records nothing when events.enabled is false", () => {
    repo = makeRepo({ config: { ...baseConfig, events: { enabled: false } } });
    repo.write("docs/specs/product.md", "x\n");
    assert.notEqual(repo.commit("docs: x\n\nPlan: M1.1").code, 0);
    assert.deepEqual(events(repo), []);
  });

  it("refuses agent edits and shell writes to the journal", () => {
    repo = makeRepo();
    const journal = journalOf(repo);
    const edit = JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: journal },
    });
    for (const payload of [
      edit,
      hookPayload(`: > "${journal}"`),
      hookPayload("rm .git/common/harness/events.jsonl"),
      hookPayload("rm -rf .git/common"),
      hookPayload(`sed -i '1d' "${journal}"`),
    ]) {
      const r = repo.node("agent-hook.mjs", [], {}, payload);
      assert.equal(r.code, 2, payload);
      assert.match(r.out, /event journal/);
    }
    assert.equal(repo.node("agent-hook.mjs", [], {}, hookPayload(`cat "${journal}"`)).code, 0);
    assert.equal(repo.node("agent-hook.mjs", [], {}, hookPayload("cp src/a.ts .")).code, 0);
  });
});

describe("events.mjs", () => {
  function seeded() {
    const r = makeRepo();
    const journal = journalOf(r);
    mkdirSync(join(journal, ".."), { recursive: true });
    const event = (ts, kind, rules, extra = {}) =>
      JSON.stringify({
        v: 1,
        ts,
        event: kind,
        gate: "guard",
        problems: rules.map((rule) => ({ rule })),
        line: "M1.1",
        branch: "main",
        head: "abc1234",
        actor: "unknown",
        session: null,
        via: "pre-commit",
        ...extra,
      });
    writeFileSync(
      journal,
      [
        event("2026-12-01T10:00:00.000Z", "refusal", ["guard.test-skipped"], {
          actor: "claude-code",
          session: "s1",
        }),
        event("2026-12-02T10:00:00.000Z", "refusal", ["guard.test-skipped"], { line: "M1.2", via: "verify" }),
        "{not json",
        event("2026-12-03T10:00:00.000Z", "refusal", ["plan.structural-edit"]),
        event("2026-12-03T11:00:00.000Z", "override", ["plan.structural-edit"]),
        event("2026-12-04T10:00:00.000Z", "override", ["guard.owned-file", "guard.owned-file"], {
          actor: "codex",
          session: "s2",
        }),
      ].join("\n") + "\n",
    );
    return r;
  }

  it("summarises by rule, with overrides, lines, actors and sessions, and skips unreadable lines", () => {
    repo = seeded();
    const r = repo.node("events.mjs");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /guard\.test-skipped\s+2\s+1\s+0\s+M1\.1, M1\.2/);
    assert.match(r.out, /plan\.structural-edit\s+1\s+0\s+1\s+M1\.1\s+← overridden as often as refused/);
    assert.match(r.out, /actors: claude-code 1, unknown 3, codex 1 · sessions: 2 · since 2026-12-01/);
    assert.match(
      r.out,
      /overrides recorded with an agent as actor[\s\S]*guard  guard\.owned-file  M1\.1  codex/,
    );
    // An override no refusal preceded (the human's own edit) is not flagged as friction.
    assert.match(r.out, /guard\.owned-file\s+0\s+0\s+1\s+M1\.1\n/);
    assert.match(r.out, /skipped 1 unreadable line/);
  });

  it("filters with --since and answers in JSON with --json", () => {
    repo = seeded();
    const r = repo.node("events.mjs", ["--since", "2026-12-03", "--json"]);
    assert.equal(r.code, 0, r.out);
    const summary = JSON.parse(r.out);
    assert.equal(summary.events, 3);
    assert.equal(summary.unreadable, 1);
    assert.deepEqual(
      summary.rules.map((x) => [x.rule, x.refusals, x.overrides]),
      [
        ["plan.structural-edit", 1, 1],
        ["guard.owned-file", 0, 1],
      ],
    );
    assert.equal(summary.agentOverrides.length, 1);
  });

  it("says so when nothing was recorded yet: the first commit, the harness itself, is not an override", () => {
    repo = makeRepo();
    const r = repo.node("events.mjs");
    assert.equal(r.code, 0);
    assert.match(r.out, /no event recorded yet/);
  });
});
