// Dependencies are the human's decision: the guard refuses unplanned ones at commit, the agent hook
// before they install (docs/harness/security.md).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { line, makeRepo, planOf } from "./helpers.mjs";

let repo;
afterEach(() => repo?.cleanup());

const manifest = {
  name: "project",
  packageManager: "pnpm@12.18.0",
  devDependencies: { vitest: "5.1.1", prettier: "3.10.1" },
};

/** A repository whose package.json is committed, and whose M1.1 has the given human-owned content. */
function withManifest(content = "Parse the input.") {
  const r = makeRepo({ plan: planOf(line("M1.1", { content }), line("M1.2")) });
  r.write("package.json", manifest);
  const added = r.commit("chore: add package.json", { HARNESS_HUMAN: "1" });
  if (added.code !== 0) throw new Error(added.out);
  return r;
}

/** Completes M1.1 with the given package.json change (and optional plan notes), as the agent would. */
function completeWith(r, change, { notes, env = {}, path = "package.json" } = {}) {
  const pkg = JSON.parse(r.read(path));
  change(pkg);
  r.write(path, pkg);
  r.setStatus("M1.1", "done");
  if (notes) {
    const plan = JSON.parse(r.read("docs/plan/plan.json"));
    plan.milestones[0].lines[0].notes = notes;
    r.write("docs/plan/plan.json", plan);
  }
  return r.commit("feat(core): do M1.1\n\nWhy.\n\nPlan: M1.1", env);
}

const refusedFor = (result, rule) => {
  assert.notEqual(result.code, 0, `expected a refusal for ${rule}`);
  assert.match(result.out, new RegExp(ruleMessage[rule]));
};
const ruleMessage = {
  "guard.dependency-added": "new dependency",
  "guard.dependency-source": "from outside the registry",
  "guard.dependency-prerelease": "is a prerelease",
  "guard.package-manager": "package manager changed",
  "guard.dependency-override": "overrides and package-manager settings",
};
const addZod = (pkg) => (pkg.dependencies = { zod: "4.1.0" });

describe("guard — dependencies", () => {
  it("refuses a new dependency the plan line does not name", () => {
    repo = withManifest();
    refusedFor(completeWith(repo, addZod), "guard.dependency-added");
  });

  it("takes a dependency the line names as planned, and as high risk: the human commits it", () => {
    repo = withManifest("Parse the input with zod.");
    const agent = completeWith(repo, addZod);
    assert.notEqual(agent.code, 0);
    assert.doesNotMatch(agent.out, /new dependency "zod" that the plan line does not name/);
    assert.match(agent.out, /high-risk change, new dependency "zod"/);
    const human = repo.run("git", ["commit", "-q", "-m", "feat(core): do M1.1\n\nWhy.\n\nPlan: M1.1"], {
      HARNESS_HUMAN: "1",
    });
    assert.equal(human.code, 0, human.out);
  });

  it("refuses a dependency named only in notes, which the agent writes", () => {
    repo = withManifest();
    refusedFor(completeWith(repo, addZod, { notes: "needs zod" }), "guard.dependency-added");
  });

  it("accepts an unplanned dependency with HARNESS_HUMAN=1", () => {
    repo = withManifest();
    const r = completeWith(repo, addZod, { env: { HARNESS_HUMAN: "1" } });
    assert.equal(r.code, 0, r.out);
  });

  it("accepts a version change and a removal of declared dependencies", () => {
    repo = withManifest();
    const r = completeWith(repo, (pkg) => {
      pkg.devDependencies.vitest = "5.2.0";
      delete pkg.devDependencies.prettier;
    });
    assert.equal(r.code, 0, r.out);
  });

  it("refuses specifiers that leave the registry, even for a named dependency", () => {
    for (const spec of ["github:colinhacks/zod", "file:../zod", "npm:zod-fork@4.1.0", "colinhacks/zod"]) {
      repo = withManifest("Parse the input with zod.");
      refusedFor(
        completeWith(repo, (pkg) => (pkg.dependencies = { zod: spec })),
        "guard.dependency-source",
      );
      repo.cleanup();
    }
    repo = null;
  });

  it("refuses a prerelease, added or moved to, unless the human accepts it", () => {
    repo = withManifest("Parse the input with zod.");
    const added = completeWith(repo, (pkg) => (pkg.dependencies = { zod: "5.0.0-beta.2" }));
    refusedFor(added, "guard.dependency-prerelease");
    assert.match(repo.node("risk.mjs").out, /new dependency "zod" .*a prerelease: 5\.0\.0-beta\.2/);
    repo.git("reset", "-q", "--hard");
    for (const spec of ["6.0.0-rc.1", "^6.0.0-0", "npm:vitest@6.0.0-beta.1"]) {
      refusedFor(
        completeWith(repo, (pkg) => (pkg.devDependencies.vitest = spec)),
        "guard.dependency-prerelease",
      );
      repo.git("reset", "-q", "--hard");
    }
    const human = completeWith(repo, (pkg) => (pkg.devDependencies.vitest = "6.0.0-rc.1"), {
      env: { HARNESS_HUMAN: "1" },
    });
    assert.equal(human.code, 0, human.out);
    // Already accepted: the next change to the manifest is not refused for it.
    const later = JSON.parse(repo.read("package.json"));
    delete later.devDependencies.prettier;
    repo.write("package.json", later);
    const next = repo.commit("fix(core): drop prettier\n\nPlan: M1.1");
    assert.equal(next.code, 0, next.out);
  });

  it("does not take a stable version or range for a prerelease", () => {
    repo = withManifest();
    for (const spec of ["6.0.0", "^6.0.0", ">=5.1.1 <7", "5.1.1 - 6.0.0", "6.0.0+build-1", "workspace:*"]) {
      const r = completeWith(repo, (pkg) => (pkg.devDependencies.vitest = spec));
      assert.equal(r.code, 0, `${spec}\n${r.out}`);
      repo.git("-c", "core.hooksPath=/dev/null", "update-ref", "HEAD", "HEAD^");
      repo.git("reset", "-q", "--hard");
    }
  });

  it("refuses a change to packageManager", () => {
    repo = withManifest();
    refusedFor(
      completeWith(repo, (pkg) => (pkg.packageManager = "pnpm@12.19.0")),
      "guard.package-manager",
    );
  });

  it("refuses a change to pnpm overrides", () => {
    repo = withManifest();
    refusedFor(
      completeWith(repo, (pkg) => (pkg.pnpm = { overrides: { vitest: "npm:evil@1.0.0" } })),
      "guard.dependency-override",
    );
  });

  it("applies the same rules to a nested workspace manifest, and accepts a name declared elsewhere", () => {
    repo = withManifest();
    mkdirSync(join(repo.dir, "packages/web"), { recursive: true });
    repo.write("packages/web/package.json", { name: "web", devDependencies: {} });
    refusedFor(
      completeWith(repo, (pkg) => (pkg.dependencies = { "left-pad": "1.3.0" }), {
        path: "packages/web/package.json",
      }),
      "guard.dependency-added",
    );
    repo.git("reset", "-q", "--hard");
    repo.write("packages/web/package.json", { name: "web", devDependencies: { vitest: "5.1.1" } });
    repo.setStatus("M1.1", "done");
    const r = repo.commit("feat(core): do M1.1\n\nWhy.\n\nPlan: M1.1");
    assert.equal(r.code, 0, r.out);
  });

  it("integrates a branch whose dependency the human applied", () => {
    repo = withManifest("Parse the input with zod.");
    repo.git("switch", "-q", "-c", "side");
    assert.equal(completeWith(repo, addZod, { env: { HARNESS_HUMAN: "1" } }).code, 0);
    repo.git("switch", "-q", "main");
    const merged = repo.run("git", ["merge", "--no-ff", "--no-edit", "side"]);
    assert.equal(merged.code, 0, merged.out);
  });
});

describe("agent hook — installing packages", () => {
  const hook = (r, command) =>
    r.node(
      "agent-hook.mjs",
      [],
      {},
      JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }),
    );

  it("refuses a package no manifest declares and the line does not name, in each ecosystem", () => {
    repo = withManifest();
    for (const command of [
      "pnpm add left-pad",
      "pnpm add -D left-pad@1.3.0",
      "pnpm --filter web add left-pad",
      "npm install --save-dev left-pad",
      "yarn add left-pad",
      "npx some-cli --help",
      "pnpm dlx create-vite my-app",
      "cd app && pnpm add left-pad",
      "pip install requests==2.32.0",
      "uv add httpx",
      "uv pip install httpx",
      "cargo add serde",
      "go get github.com/acme/tool@v1.2.0",
    ]) {
      const r = hook(repo, command);
      assert.equal(r.code, 2, command);
      assert.match(r.out, /a dependency is the human's decision/, command);
    }
  });

  it("accepts declared packages, local binaries, plain installs and packages the line in progress names", () => {
    repo = withManifest("Parse the input with zod and validate with httpx.");
    repo.setStatus("M1.1", "in_progress");
    mkdirSync(join(repo.dir, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(repo.dir, "node_modules/.bin/tsc"), "");
    for (const command of [
      "pnpm add -D vitest",
      "npx prettier --check .",
      "npx tsc --noEmit",
      "pnpm install",
      "pnpm install --frozen-lockfile",
      "npm ci",
      "pnpm add zod@4.1.0",
      "uv add httpx",
      "echo pnpm add left-pad",
    ]) {
      const r = hook(repo, command);
      assert.equal(r.code, 0, `${command}\n${r.out}`);
    }
  });

  it("reads through redirections: neither their & nor their target is a package", () => {
    repo = withManifest("Parse the input with zod.");
    repo.setStatus("M1.1", "in_progress");
    const redirections = [
      "2>&1",
      "> install.log",
      ">install.log 2>&1",
      "2>/dev/null",
      "&>install.log",
      "&>> 'my install.log'",
      "2>&1 | tail -5",
      ">&2",
      "< /dev/null",
    ];
    for (const redirection of redirections) {
      const named = hook(repo, `pnpm add --save-exact zod@4.1.0 ${redirection}`);
      assert.equal(named.code, 0, `${redirection}\n${named.out}`);
      for (const command of [
        `pnpm add zod left-pad ${redirection}`,
        `pnpm add zod && pnpm add left-pad ${redirection}`,
      ])
        assert.match(hook(repo, command).out, /installing or running "left-pad"/, command);
    }
    for (const command of [
      "pnpm add > install.log left-pad",
      "2>&1 pnpm add left-pad",
      "pnpm test 2>&1 && pnpm add left-pad",
      "pnpm test > test.log; pnpm add left-pad",
      "pnpm test > test.log\npnpm add left-pad",
      "pnpm test &> test.log & pnpm add left-pad",
    ])
      assert.match(hook(repo, command).out, /installing or running "left-pad"/, command);
    assert.match(hook(repo, 'pip install "requests>=2" 2>&1').out, /installing or running "requests"/);
  });

  it("says to start the next line when that line names the package", () => {
    repo = withManifest("Parse the input with zod.");
    const early = hook(repo, "pnpm add zod");
    assert.equal(early.code, 2);
    assert.match(early.out, /"zod", named by M1\.1, which is not in progress/);
    assert.match(early.out, /set its status to "in_progress" in docs\/plan\/plan\.json first/);
    assert.doesNotMatch(early.out, /human/);
    // A package nobody named stays the human's decision, even next to a named one.
    assert.match(hook(repo, "pnpm add zod left-pad").out, /"left-pad".*a dependency is the human's decision/);
    repo.setStatus("M1.1", "in_progress");
    assert.equal(hook(repo, "pnpm add zod").code, 0);
  });

  it("does not suggest a line that cannot start yet, or starting a second one", () => {
    const zod = { content: "Parse the input with zod." };
    const plans = {
      "M1.2 waits for M1.1": planOf(line("M1.1"), line("M1.2", zod)),
      "M1.1 is in progress": planOf(
        line("M1.1", { status: "in_progress" }),
        line("M1.2", { ...zod, dependsOn: [] }),
      ),
    };
    for (const [name, plan] of Object.entries(plans)) {
      repo?.cleanup();
      repo = makeRepo({ plan });
      const r = hook(repo, "pnpm add zod");
      assert.equal(r.code, 2, name);
      assert.match(r.out, /a dependency is the human's decision/, name);
      assert.doesNotMatch(r.out, /set its status/, name);
    }
  });

  it("records the refusal under hook.dependency-install", () => {
    repo = withManifest();
    assert.equal(hook(repo, "pnpm add left-pad").code, 2);
    const journal = repo.read(repo.git("rev-parse", "--git-path", "common/harness/events.jsonl"));
    assert.match(journal.trim().split("\n").at(-1), /"rule":"hook\.dependency-install"/);
  });
});
