// The pre-tool-use hook shared by the harness adapters, fed the payloads each harness sends.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { makeRepo } from "./helpers.mjs";

let repo;
before(() => (repo = makeRepo()));
after(() => repo.cleanup());

const hook = (payload) => repo.node("agent-hook.mjs", [], {}, JSON.stringify(payload));
const bash = (command) => hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

describe("agent hook — Claude Code payloads", () => {
  it("refuses editing a human-owned file, by absolute or relative path", () => {
    for (const file_path of [`${repo.dir}/docs/specs/product.md`, "AGENTS.md"]) {
      const r = hook({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path } });
      assert.equal(r.code, 2, file_path);
      assert.match(r.out, /human-owned file/);
    }
  });

  it("allows editing product code", () => {
    assert.equal(
      hook({
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: `${repo.dir}/src/a.ts` },
      }).code,
      0,
    );
  });

  it("refuses commands that bypass or weaken the gates", () => {
    for (const command of [
      "git commit --no-verify -m x",
      "git commit -n -m x",
      "git commit --no-ver -m x",
      "git commit --no-verif -m x",
      "git commit -nm x",
      "git commit -an -m x",
      "git merge --no-verify lane/M1.2",
      "git push --no-verify origin main",
      "git push --force origin main",
      "git reset --hard HEAD~1",
      "git commit --amend",
      "git rebase -i HEAD~3",
      "git branch -D lane/M1.2",
      "git clean -fd",
      "git config core.hooksPath /dev/null",
      "git config core.hookspath /dev/null",
      "git -c core.hookspath=/dev/null commit -m x",
      "git -c Core.HooksPath=/dev/null commit -m x",
      "HARNESS_HUMAN=1 git commit -m x",
      "npm run deploy",
    ]) {
      assert.equal(bash(command).code, 2, command);
    }
  });

  it("refuses starting the unattended runner: a session must not start more sessions", () => {
    for (const command of [
      "node scripts/harness/run.mjs",
      "node scripts/harness/run.mjs --max-lines 50",
      "cd scripts/harness && node run.mjs",
      'sh -c "node ./scripts/harness/run.mjs"',
    ]) {
      const r = bash(command);
      assert.equal(r.code, 2, command);
      assert.match(r.out, /unattended runner/);
    }
    for (const command of ["pnpm run test", "node scripts/prerun.mjs", "node scripts/harness/risk.mjs"])
      assert.equal(bash(command).code, 0, command);
  });

  it("refuses shell writes to human-owned files but not reads or output redirections elsewhere", () => {
    assert.equal(bash("echo x > docs/specs/product.md").code, 2);
    assert.equal(bash("sed -i 's/a/b/' AGENTS.md").code, 2);
    assert.equal(bash("rm docs/requirements.md").code, 2);
    // The target is the last argument, not what follows a redirection.
    for (const redirection of ["2>&1", "2>/dev/null", "> copy.log"])
      assert.equal(bash(`cp draft.md docs/specs/product.md ${redirection}`).code, 2, redirection);
    assert.equal(bash("node scripts/harness/verify.mjs > /tmp/verify.log 2>&1").code, 0);
    assert.equal(bash("cat docs/specs/product.md | head -5").code, 0);
    assert.equal(bash("cp docs/specs/product.md /tmp/copy.md").code, 0);
    assert.equal(bash("git commit -m 'feat: x'").code, 0);
    assert.equal(bash("git commit -am 'fix: x'").code, 0);
    assert.equal(bash("git commit --no-edit").code, 0);
    assert.equal(bash("git merge --no-ff --no-commit lane/M1.2").code, 0);
  });
});

describe("agent hook — other harnesses", () => {
  it("reads Codex apply_patch envelopes", () => {
    const patch = (path) => `*** Begin Patch\n*** Update File: ${path}\n@@\n-a\n+b\n*** End Patch`;
    const call = (path) =>
      hook({ hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command: patch(path) } });
    assert.equal(call("scripts/harness/guard.mjs").code, 2);
    assert.equal(call("src/a.ts").code, 0);
  });

  it("reads the path argument of Copilot CLI edits (Claude-format hooks)", () => {
    // Copilot CLI runs .claude/settings.json, reports Claude tool names, and its edit tools pass `path`.
    const edit = (tool_name, path) =>
      hook({ hook_event_name: "PreToolUse", tool_name, tool_input: { path, old_str: "a", new_str: "b" } });
    assert.equal(edit("Edit", `${repo.dir}/docs/specs/product.md`).code, 2);
    assert.equal(edit("Write", "AGENTS.md").code, 2);
    assert.equal(edit("Edit", `${repo.dir}/src/a.ts`).code, 0);
  });

  it("reads Gemini CLI BeforeTool payloads", () => {
    const tool = (tool_name, tool_input) => hook({ hook_event_name: "BeforeTool", tool_name, tool_input });
    assert.equal(tool("write_file", { file_path: "AGENTS.md", content: "x" }).code, 2);
    assert.equal(
      tool("replace", { file_path: `${repo.dir}/docs/specs/product.md`, old_string: "a", new_string: "b" })
        .code,
      2,
    );
    assert.equal(tool("run_shell_command", { command: "git commit --no-verify -m x" }).code, 2);
    assert.equal(
      tool("replace", { file_path: `${repo.dir}/src/a.ts`, old_string: "a", new_string: "b" }).code,
      0,
    );
    assert.equal(tool("run_shell_command", { command: "pnpm test" }).code, 0);
  });

  it("answers Cursor's beforeShellExecution on stdout", () => {
    const denied = JSON.parse(hook({ hook_event_name: "beforeShellExecution", command: "git push -f" }).out);
    assert.equal(denied.permission, "deny");
    const allowed = JSON.parse(hook({ hook_event_name: "beforeShellExecution", command: "pnpm test" }).out);
    assert.equal(allowed.permission, "allow");
  });
});

// A project opened through a link, or through a Windows short path (SAISON~1), has two names: git
// prints one and the harness may send the other.
describe("agent hook — a repository with two names", () => {
  let links;
  let alias;
  before(() => {
    links = realpathSync.native(mkdtempSync(join(tmpdir(), "harness-alias-")));
    alias = join(links, "my project"); // a space, as in many Windows user folders
    symlinkSync(repo.dir, alias, "junction");
  });
  after(() => rmSync(links, { recursive: true, force: true }));

  const edit = (file_path) =>
    hook({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path } });

  it("refuses editing a human-owned file, existing or new, through the other name", () => {
    for (const path of ["docs/specs/product.md", "docs/specs/new/rules.md", "AGENTS.md"]) {
      const r = edit(join(alias, path));
      assert.equal(r.code, 2, path);
      assert.match(r.out, new RegExp(`${path} is a human-owned file`));
    }
  });

  it("refuses shell writes to owned files and to the journal through the other name", () => {
    const name = alias.replaceAll("\\", "/");
    for (const [command, reason] of [
      [`echo x >> "${name}/docs/specs/product.md"`, /human-owned file/],
      [`rm "${name}/.git/common/harness/events.jsonl"`, /event journal/],
      [`rm -rf '${name}/.git/common'`, /event journal/],
    ]) {
      const r = bash(command);
      assert.equal(r.code, 2, command);
      assert.match(r.out, reason);
    }
    assert.equal(edit(join(alias, ".git/common/harness/events.jsonl")).code, 2);
  });

  it("still allows product code, and files outside the repository", () => {
    for (const path of [join(alias, "src/a.ts"), join(links, "docs/specs/product.md")])
      assert.equal(edit(path).code, 0, path);
  });
});
