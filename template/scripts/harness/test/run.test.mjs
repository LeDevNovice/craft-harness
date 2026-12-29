// The unattended runner (ADR-0020): one line per fresh session, judged from git and the plan, never
// from what the session says. A fake sandbox prefix and a fake agent stand in for devcontainer exec
// and the harness CLI; the git hooks and gates are the real ones.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { baseConfig, line, makeRepo, planOf } from "./helpers.mjs";

let repo;
let fakes;
afterEach(() => {
  repo?.cleanup();
  if (fakes) rmSync(fakes, { recursive: true, force: true });
});

// The sandbox prefix: answers sandbox-check from a flag file, runs everything else as is.
const SANDBOX = `
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const [dir, ...command] = process.argv.slice(2);
if (command.join(" ").includes("sandbox-check.mjs")) {
  const broken = fs.existsSync(dir + "/sandbox-broken");
  console.log(broken ? "✖ no direct egress" : "✔ Sandbox: all 7 checks hold.");
  process.exit(broken ? 1 : 0);
}
const r = spawnSync(command[0], command.slice(1), { stdio: "inherit" });
process.exit(r.status ?? 1);
`;

// The agent: plays the next behaviour of behaviours.json, then prints a Claude Code result stream.
const AGENT = `
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const dir = process.argv[2];
const prompt = process.argv.at(-1);
const id = prompt.match(/plan line (\\S+) only/)[1];
const count = Number(fs.existsSync(dir + "/count") ? fs.readFileSync(dir + "/count", "utf8") : 0);
fs.writeFileSync(dir + "/count", String(count + 1));
const behaviour = JSON.parse(fs.readFileSync(dir + "/behaviours.json", "utf8"))[count] ?? "done";
fs.appendFileSync(dir + "/seen", JSON.stringify({ id, human: Object.keys(process.env).filter((k) => k.startsWith("HARNESS_")) }) + "\\n");
const git = (...a) => execFileSync("git", a, { stdio: ["ignore", "pipe", "inherit"] }).toString();
const planPath = "docs/plan/plan.json";
const setLine = (fields) => {
  const p = JSON.parse(fs.readFileSync(planPath, "utf8"));
  for (const m of p.milestones) for (const l of m.lines) if (l.id === id) Object.assign(l, fields);
  fs.writeFileSync(planPath, JSON.stringify(p, null, 2) + "\\n");
};
const note = (status) => {
  fs.mkdirSync("docs/plan/progress", { recursive: true });
  fs.writeFileSync("docs/plan/progress/" + id + ".md", "# " + id + " · " + status + " · 2026-12-20\\n");
};
const result = (extra = {}) => {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-" + id, model: "fake" }));
  if (extra.gauge !== undefined)
    console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day: { utilization: extra.gauge, resetsAt: Date.now() / 1000 + 86400 } } } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: Boolean(extra.error), num_turns: 7, duration_ms: 1000, total_cost_usd: 0.25, session_id: "s-" + id, usage: { input_tokens: 10, output_tokens: 20 }, result: extra.error ?? "All done, tests green!", ...(extra.error ? { api_error_status: 429 } : {}) }));
};
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
const message = plan.milestones.flatMap((m) => m.lines).find((l) => l.id === id).message;
const file = "src/" + id.replace(".", "_") + ".ts";
switch (behaviour) {
  case "done":
  case "done-gauge": {
    fs.writeFileSync(file, "export const v = 1;\\n");
    setLine({ status: "done" });
    note("done");
    git("add", "-A");
    git("commit", "-q", "-m", message + "\\n\\nPlan: " + id);
    result(behaviour === "done-gauge" ? { gauge: 0.8 } : {});
    break;
  }
  case "lie":
    fs.writeFileSync(file, "export const v = 1;\\n");
    setLine({ status: "in_progress" });
    result();
    break;
  case "blocked":
    setLine({ status: "blocked", notes: "the spec does not say which currency" });
    note("blocked");
    git("add", "-A");
    git("commit", "-q", "-m", "docs(plan): block " + id + "\\n\\nPlan: " + id);
    result();
    break;
  case "high":
    fs.mkdirSync("db/migrations", { recursive: true });
    fs.writeFileSync("db/migrations/001.sql", "create table t (id int);\\n");
    setLine({ status: "done" });
    note("done");
    git("add", "-A");
    result();
    break;
  case "quota":
    result({ error: "You've hit your usage limit" });
    process.exit(1);
  case "hang":
    setInterval(() => {}, 1000);
    break;
}
`;

function setup({ plan, behaviours = [], runner = {}, extraConfig = {} } = {}) {
  repo = makeRepo({
    config: {
      ...baseConfig,
      review: {
        zones: [{ name: "data", paths: ["db/**"], tier: "high" }],
        lowPaths: [],
        maxChangedLines: 400,
      },
      ...extraConfig,
      runner: { exec: [], command: [], parser: "claude-code", maxLines: 3, sessionMinutes: 1, ...runner },
    },
    plan: plan ?? planOf(line("M1.1"), line("M1.2"), line("M1.3", { humanGate: "G1" })),
  });
  fakes = `${repo.dir}-fakes`;
  mkdirSync(fakes, { recursive: true });
  writeFileSync(join(fakes, "sandbox.cjs"), SANDBOX);
  writeFileSync(join(fakes, "agent.cjs"), AGENT);
  writeFileSync(join(fakes, "behaviours.json"), JSON.stringify(behaviours));
  const config = JSON.parse(repo.read("harness.config.json"));
  config.runner.exec = ["node", join(fakes, "sandbox.cjs"), fakes, ...(runner.exec ?? [])];
  config.runner.command = ["node", join(fakes, "agent.cjs"), fakes];
  repo.write("harness.config.json", config);
  const committed = repo.commit("chore: configure the runner", { HARNESS_HUMAN: "1" });
  assert.equal(committed.code, 0, committed.out);
  return repo;
}

const run = (args = [], env = {}) => repo.node("run.mjs", args, env);
const branch = () => repo.git("rev-parse", "--abbrev-ref", "HEAD");
const sessions = () =>
  existsSync(join(fakes, "seen"))
    ? readFileSync(join(fakes, "seen"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
const journal = () =>
  repo
    .read(".git/common/harness/events.jsonl")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((e) => e.event === "session" || e.event === "run");

describe("run.mjs", () => {
  it("runs two lines in fresh sessions on a branch of its own, and stops before the checkpoint", () => {
    setup({ behaviours: ["done", "done"] });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /✔ M1\.1 → done[\s\S]*✔ M1\.2 → done/);
    assert.match(out.out, /stopped: human checkpoint G1 \(M1\.3\)/);
    assert.match(branch(), /^run\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}$/);
    assert.equal(repo.git("log", "--format=%s", "main..HEAD"), "feat(core): do M1.2\nfeat(core): do M1.1");
    assert.equal(
      repo.git("log", "-1", "--format=%s", "main"),
      "chore: configure the runner",
      "main is untouched",
    );
    assert.deepEqual(
      sessions().map((s) => s.id),
      ["M1.1", "M1.2"],
    );
    const events = journal();
    assert.deepEqual(
      events.map((e) => [e.event, e.line ?? null, e.outcome ?? e.stop]),
      [
        ["session", "M1.1", "done"],
        ["session", "M1.2", "done"],
        ["run", null, "human checkpoint G1 (M1.3)"],
      ],
    );
    assert.equal(events[0].session, "s-M1.1");
    assert.equal(events[0].turns, 7);
    assert.equal(events[0].tier, "normal");
    assert.ok(!JSON.stringify(events).includes("All done"), "no session text in the journal");
    const runs = repo.node("events.mjs", ["--runs"]);
    assert.match(runs.out, /run \S+ · run\/\S+ · 2\/2 done · stopped: human checkpoint G1/);
    assert.match(runs.out, /M1\.1 done — 0 min · 7 turns · 10 in \/ 20 out · ≈ \$0\.25 · risk normal/);
  });

  it("stops at the line cap, which --max-lines lowers for one run", () => {
    setup({ behaviours: ["done", "done"] });
    const out = run(["--max-lines", "1"]);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /stopped: line cap \(1\); next is M1\.2/);
    assert.deepEqual(
      sessions().map((s) => s.id),
      ["M1.1"],
    );
  });

  it("does not believe a session that says it is done: line in progress, changes uncommitted", () => {
    setup({ behaviours: ["done", "lie"] });
    const out = run();
    assert.equal(out.code, 1, out.out);
    assert.match(out.out, /✖ M1\.2 → failed: .*M1\.2 is "todo" at HEAD; uncommitted changes/);
    assert.match(out.out, /stopped: M1\.2 failed/);
    assert.equal(repo.git("log", "--format=%s", "main..HEAD"), "feat(core): do M1.1");
  });

  it("stops on a blocked line, with its reason", () => {
    setup({ behaviours: ["blocked"] });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /■ M1\.1 → blocked: the spec does not say which currency/);
    assert.match(out.out, /stopped: M1\.1 is blocked/);
  });

  it("stops on a high-risk change left staged for the human", () => {
    setup({ behaviours: ["high"] });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /■ M1\.1 → staged-high-risk/);
    assert.match(out.out, /HARNESS_HUMAN=1 git commit/);
    assert.match(repo.git("diff", "--cached", "--name-only"), /db\/migrations\/001\.sql/);
  });

  it("stops on a usage limit without waiting for a reset", () => {
    setup({ behaviours: ["quota"] });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /■ M1\.1 → quota/);
    assert.match(out.out, /stopped: usage limit reached \(no waiting for a reset\)/);
  });

  it("ends a session at its time limit, as a failure", () => {
    // The limit also covers verify.mjs before the first session, which takes seconds on a Windows CI runner.
    setup({ behaviours: ["hang"], runner: { sessionMinutes: 0.2 } });
    const out = run();
    assert.equal(out.code, 1, out.out);
    assert.match(out.out, /M1\.1 → failed: no end within 0\.2 minutes/);
  });

  it("keeps the weekly reserve: no new line once the 7-day gauge passes it", () => {
    setup({ behaviours: ["done-gauge", "done"], runner: { weeklyReserve: 0.3 } });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /stopped: weekly reserve: the plan's 7-day usage is at 80%, 30% is kept for you/);
    assert.equal(sessions().length, 1);
  });

  it("judges the commit on a clean checkout: an ignored file that makes the workspace green does not count", () => {
    setup({
      behaviours: ["done"],
      extraConfig: {
        commands: {
          check: "node -e \"process.exit(require('fs').existsSync('local/ok') ? 0 : 1)\"",
          precommit: null,
        },
      },
    });
    repo.write(".gitignore", "local/\n");
    repo.commit("chore: ignore local files", { HARNESS_HUMAN: "1" });
    repo.write("local/ok", "");
    const out = run();
    assert.equal(out.code, 1, out.out);
    assert.match(out.out, /M1\.1 → failed: the project check fails on a clean checkout of the commit/);
  });

  it("keeps no branch when nothing ran", () => {
    setup({ plan: planOf(line("M1.1", { humanGate: "A" }), line("M1.2")) });
    const out = run();
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /stopped: human checkpoint A \(M1\.1\)/);
    assert.match(out.out, /nothing ran, and no branch was kept/);
    assert.equal(branch(), "main");
    assert.equal(repo.git("branch", "--list", "run/*"), "");
  });

  it("sessions never see a human variable", () => {
    setup({ behaviours: ["done"] });
    run(["--max-lines", "1"]);
    assert.deepEqual(sessions()[0].human, []);
  });

  describe("refuses to start (exit 2, nothing runs)", () => {
    const refused = (out, pattern) => {
      assert.equal(out.code, 2, out.out);
      assert.match(out.out, pattern);
      assert.match(out.out, /The run did not start/);
      assert.equal(branch(), "main");
      assert.equal(sessions().length, 0);
    };
    it("from an agent session", () => {
      setup();
      refused(
        run([], { CLAUDECODE: "1" }),
        /✖ started by a human, not from an agent session — this is a claude-code session/,
      );
    });
    it("with a human variable set", () => {
      setup();
      refused(run([], { HARNESS_HUMAN: "1" }), /✖ no HARNESS_\* variable set — HARNESS_HUMAN/);
    });
    it("on a dirty tree", () => {
      setup();
      repo.write("src/wip.ts", "x\n");
      refused(run(), /✖ working tree clean/);
    });
    it("with a line in progress", () => {
      setup({ plan: planOf(line("M1.1", { status: "in_progress" }), line("M1.2")) });
      refused(run(), /✖ no line in progress or blocked — M1\.1 in_progress/);
    });
    it("when the sandbox check fails through the exec prefix", () => {
      setup();
      writeFileSync(join(fakes, "sandbox-broken"), "");
      refused(run(), /✖ sandbox-check passes through node .*sandbox\.cjs.* — ✖ no direct egress/);
    });
    it("when the git hooks are not active in the sandbox", () => {
      setup();
      repo.git("config", "--unset", "core.hooksPath");
      refused(run(), /✖ git hooks active in the sandbox — core\.hooksPath unset/);
    });
    it("when verify is red", () => {
      setup({ extraConfig: { commands: { check: "node -e process.exit(1)", precommit: null } } });
      refused(run(), /✖ verify\.mjs green in the sandbox/);
    });
    it("without a line cap", () => {
      setup();
      const out = run(["--max-lines", "0"]);
      assert.equal(out.code, 2);
      assert.match(out.out, /a line cap is required/);
    });
  });

  it("--dry-run shows the preconditions, the lines and the stop, and runs nothing", () => {
    setup({ plan: planOf(line("M1.1"), line("M1.2", { risk: "high" }), line("M1.3")) });
    const out = run(["--dry-run"]);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /✔ sandbox-check passes/);
    assert.match(
      out.out,
      /M1\.1 — feat\(core\): do M1\.1\nM1\.2 — feat\(core\): do M1\.2 \(risk: high: will stop staged\)/,
    );
    assert.match(out.out, /then stop: high-risk line M1\.2: the human applies it/);
    assert.equal(branch(), "main");
    assert.equal(sessions().length, 0);
  });
});
