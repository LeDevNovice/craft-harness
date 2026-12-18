# Changelog

Versions are git tags; `copier update` moves a project between them.

## Unreleased

### Gates

- Every gate records its refusals, and each `HARNESS_*` override that lifted one, in a local event
  journal, `.git/common/harness/events.jsonl`: rule ids, paths, plan line, branch, head, a
  best-effort actor and session, and where the gate ran. Never commands, diffs or messages. Shared
  by lane worktrees, never committed, fail-open, and the agent hook refuses writes to it.
  `node scripts/harness/events.mjs [--since <date>] [--json]` summarises it by rule; skill
  `audit-harness` reads it, and the assumptions register names the rule ids each signal counts.
  Turn it off with `"events": { "enabled": false }` (ADR-0015, #24).
- Lanes that hold a human-approved change integrate again. During a merge, the guard and
  `plan-check --staged` judge only the merge resolution, a problem that appears against `HEAD` and
  against every merged parent. Before, `lanes.mjs finish` judged the lane's whole diff again without
  the human variable its commits carried, and refused an owned file edited with `HARNESS_HUMAN=1`, a
  test skipped with `HARNESS_ALLOW_TEST_CHANGE=1` or a plan edited with `HARNESS_PLAN_EDIT=1` (#27).
- The agent hook refuses `core.hooksPath` in any letter case (`git -c core.hookspath=…`): git
  config keys are case-insensitive, and the lowercase spelling slipped through (#22).

### TypeScript profile

- Added dependencies keep an exact version again: `saveExact: true` moves to `pnpm-workspace.yaml`,
  as pnpm 11+ ignores the `save-exact=true` of `.npmrc`, and `.npmrc` is gone (its other line,
  `engine-strict=false`, is pnpm's default) (#21).

### Upgrading

- `uvx copier update` adds `"events": { "enabled": true }` to `harness.config.json` (a human-owned
  file, so commit the update with `HARNESS_HUMAN=1`); the journal starts with the next refusal.
- `uvx copier update` adds `saveExact: true` to `pnpm-workspace.yaml` and deletes `.npmrc`, even
  when you added lines of your own to it (a private registry, an auth token reference). If you did,
  restore it (`git checkout HEAD -- .npmrc`) and remove only the template's two lines. Then
  `node scripts/harness/verify.mjs` and commit with `HARNESS_HUMAN=1`.

## v0.3.0 — 2026-12-13

From an idea to specifications the agent can plan from: a tenth skill, and the guides that point
to it. No gate, adapter or profile changes. 37 self-tests.

### Skills

- New skill `draft-specs`: the agent drafts the product and technical specs, requirements (EARS
  patterns, one acceptance case each), stack ADRs and glossary from the human's own material, as a
  proposal in `docs/plan/proposals/<date>/` that mirrors the repository paths. Every statement cites
  its source or is marked proposed and listed in `questions.md` (ADR-0014).
- `docs/harness/README.md`, `docs/plan/README.md`, `docs/plan/proposals/README.md`, the assumptions
  register and the content of the checkpoint A line in `plan.json` mention it.

### Upgrading from v0.2.0

- `uvx copier update`, review the result, run `node scripts/harness/verify.mjs`, then commit it as
  a human plan edit: `HARNESS_HUMAN=1 HARNESS_PLAN_EDIT=1 git commit …`. The update rewrites the
  `content` of the checkpoint A line in `docs/plan/plan.json` (done or not), which `plan-check`
  treats as a structural change. To keep your wording instead, restore that file before
  committing (`git checkout HEAD -- docs/plan/plan.json`) and `HARNESS_HUMAN=1` is enough.
- Claude Code finds the new skill through the `.claude/skills` link; Codex, Gemini CLI and the
  others read `.agents/skills`. Hook files are unchanged: nothing to trust again.

## v0.2.0 — 2026-11-23

Review of v0.1.0 against the gates' own promises and the harnesses of November 2026: three gate
bypasses closed, two adapter claims corrected, two adapters added. 37 self-tests.

### Gates

- `plan-check` refuses a line newly marked `provided` without `HARNESS_PLAN_EDIT=1`. An agent could
  otherwise skip a line, its requirement test and a human checkpoint (#4).
- TypeScript profile: `tsconfig.json`, `vitest.config.*`, `.oxlintrc.json` and
  `.dependency-cruiser.cjs` are human-owned, and `commands.check`/`precommit` hold the literal
  commands instead of `pnpm -s check`. An agent could otherwise relax strictness, exclude a test or
  empty the `check` script, and every gate stayed green (#1).
- The agent hook refuses abbreviated `--no-verify` (`--no-ver`) and clustered short flags
  (`git commit -nm`). The docs now say what CI re-checks and what it does not (#5); replaying the
  per-commit rules in CI is an open question (#10).
- The pre-commit guard tracks paths with non-ASCII characters or spaces. Git quoted them, so edits to
  such owned files and skipped tests in such test files went unnoticed (#6).

### Harnesses

- DeepSeek Harness is supported through the standards (`AGENTS.md`, `.agents/skills`, git hooks,
  CI) instead of a hooks adapter, and is no longer selected by default. Its bridge never matched the
  generated `.claude/settings.json` (#2, ADR-0011).
- `.claude/settings.json` hook commands fall back to the git root when `CLAUDE_PROJECT_DIR` is unset,
  and `agent-hook.mjs` reads the `path` argument. Copilot CLI runs that file: its edits went
  unchecked, and a missing `CLAUDE_PROJECT_DIR` made the hook fail, which Copilot turns into a
  refusal of every tool call (#3).
- Gemini CLI gets a `BeforeTool` hook in `.gemini/settings.json` that runs `agent-hook.mjs` on
  `write_file`, `replace` and `run_shell_command`; the `.gemini/skills` link is gone, as Gemini reads
  `.agents/skills` (#3, ADR-0012).
- With Copilot selected, `.github/workflows/copilot-setup-steps.yml` installs the dependencies and
  activates the git hooks in the Copilot cloud agent's sandbox before it starts (#3, ADR-0013).

### Upgrading from v0.1.0

- `uvx copier update`, review the result, run `node scripts/harness/verify.mjs`, and commit it as a
  human change (`HARNESS_HUMAN=1`): it updates owned files (`harness.config.json`,
  `scripts/harness/` and its self-tests, `.github/`, adapters).
- Copier does not delete files the template no longer produces. Projects generated with DeepSeek
  Harness and neither Claude Code nor Cursor keep `.claude/`: remove it in the same human commit.
  The old `.gemini/skills` link stays too; it is harmless.
- Gemini CLI asks you to accept the new project hooks; Codex hooks are unchanged.
- The Copilot setup steps only take effect once they are on the default branch; run them once from
  the Actions tab.
- TypeScript profile: from now on, changes to `tsconfig.json`, `vitest.config.*`, `.oxlintrc.json` and
  `.dependency-cruiser.cjs` are human commits.

## v0.1.0 — 2026-11-21

First release, extracted from the Deux Places agent kit and generalized (see `docs/lineage.md`).

- Language-agnostic harness core: status, verify, plan-check, requirements-check, guard, commit-msg,
  agent-hook, lanes, review-prompt, install; configured by `harness.config.json`; 33 self-tests.
- Nine Agent Skills, `AGENTS.md` ≈ 100 lines, specs/requirements/ADR/plan skeletons, harness guide,
  assumptions register, security notes.
- Adapters: Claude Code, Codex, DeepSeek Harness, Cursor, GitHub Copilot, Gemini CLI.
- Optional parallel lanes (`dependsOn`, `touches`, worktrees, serial verified integration).
- TypeScript profile: pnpm, TypeScript 7, Vitest 5, oxlint, Prettier, dependency-cruiser (SWC parser).
