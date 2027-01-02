# Changelog

Versions are git tags; `copier update` moves a project between them.

## v0.6.0 — 2027-01-02

What a first real project taught, beyond its bugs: find out early that CI never ran, that people do not
understand the product, or that a line is too large; change a delivered requirement without fighting the
harness; review every commit of a line. Five issues closed (#51 to #55). 168 self-tests.

### Workflow

- A project whose CI never ran is told so (#52). On one project GitHub had not registered `ci.yml`, and it
  was found at the checkpoint, eight plan lines after the first push. The quick start and the guide now
  make a green first run a step of its own. `status.mjs` warns when the pushed branch has no run, or gives
  the result of the last one; it asks GitHub through `gh`, and says nothing without it. The evidence pack
  holds the CI result of the reviewed commit, or "no CI evidence" and why.
- Someone tries the product before the end of the milestone (#51). On one project the code followed the
  specs, 168 tests were green, and the first person to play did not understand the game. `draft-specs` lists
  what a first-time user must understand as assumptions to test, `plan-from-spec` puts a short human trial
  after the first usable slice, and the evidence pack holds the trial notes, or "no trial". The guide
  suggests a throwaway prototype when the riskiest assumption is about use.
- The size of a plan line is estimated before the code (#54). A line of 588 changed lines, for a limit of 400,
  was only caught once written. `plan-from-spec` estimates each line against `maxChangedLines` and splits
  those at risk; `start-session` stops and proposes a split when the next line looks too large. No automatic
  threshold: one project is not enough to calibrate it.
- A delivered requirement can change (#53, ADR-0021). The test of the old rule was enough to report the new
  one as covered, and the agent had to stop on the test that contradicted it. A plan line now lists the ids
  in `changes`: the agent rewrites their tests, and `requirements-check` refuses to finish the line while
  they are untouched (`requirements.stale-tests`). It warns whenever a delivered requirement changed after
  its tests; the trailer `Same-rule: <id>` is for a change of words only. The guide has the steps.
- The fresh-context reviewer also gets the preparatory `refactor:` commits of a line (#55), which nobody
  reviewed before the checkpoint. `review-prompt.mjs` shows them apart from the staged diff, and any change
  of behaviour in them is a finding. The progress note says which commits the review covered.
- The review prompt of a large milestone no longer fails when its diff is over 1 MiB.

### Upgrading

From v0.5.0, in this order. Nothing new turns a green project red. From v0.4.0, the steps of v0.5.0 apply
too: one `uvx copier update` covers both versions.

1. `uvx copier update`, then `node scripts/harness/verify.mjs`.
2. Commit with `HARNESS_HUMAN=1`.
3. If `verify.mjs` warns that a requirement changed after its tests, read those tests. If they prove the old
   rule, plan a line with `"changes": ["<id>"]`. If the rule is the same in other words, say so:
   `HARNESS_HUMAN=1 git commit --allow-empty -m "docs: same rule" -m "Same-rule: <id>"`.
4. On a pushed branch, run `node scripts/harness/status.mjs`. On `NO CI RUN`, follow the guide, *First CI
   run*.
5. If people use your product and nobody has tried it yet, add a trial line to the current milestone (guide,
   *Try it early*).

## v0.5.0 — 2027-01-01

Gates that said green when they should not have, and refusals that were wrong: the review prompt, the
mutation score, requirement ranges, prereleases and the imports of `domain/` are now checked as the
rules describe them, and the harness works on Windows. Each milestone has its own branch. Eleven
issues closed (#41 to #50, #63). 157 self-tests.

### Gates

- The agent hook recognises the repository under another name (#49). Opened through a link or a
  Windows short path (`C:\Users\FIRSTL~1\…`), a project had two names, and an edit to a human-owned
  file or to the event journal by absolute path was taken for a file outside the repository. Quoted
  paths that contain spaces are read whole in shell writes.
- Pushing no longer runs the harness self-tests (#49): they start hundreds of processes, which took
  hours on one Windows machine (3 minutes on a Windows CI runner) and left `--no-verify` as the only way out. `pre-push` runs `verify.mjs --push`:
  plan, requirements, project check. CI still runs the self-tests, with `verify.mjs --ci`.
- The review prompt quotes each cited requirement whole (#50). `review-prompt.mjs` kept only the rows
  that name an id: a rule wrapped over several lines lost its end, and rows of other requirements that
  mention the id were added, so a reviewer could approve a change on half a rule. An id is now
  defined where it opens a list item, a heading or a table row. The prompt is refused when a cited id
  has no definition, instead of printing "(not found)".
- `plan-check` refuses a range of requirements in a plan line (#63). "REQ-05 to REQ-10" was read as
  two ids: the four in between needed no test and never reached the reviewer. The message lists the ids
  to write instead. A line that was already finished only gives a warning.
- The agent hook reads through redirections (#45). `pnpm add xstate 2>&1` was refused, because `2>` was
  taken for a package. For the same reason, `cp draft.md docs/specs/product.md 2>&1`, a write to a
  human-owned file, was let through.
- When the next plan line names a package but is not in progress yet, the hook says so and asks to set
  the line's status first (#46). It said that the plan line did not name the package.
- The guard refuses a prerelease added to a manifest, or a move to one, unless the human accepts it
  (#44, `guard.dependency-prerelease`), and `risk.mjs` points one out in a new dependency. When the
  stable release is younger than `minimumReleaseAge`, `pnpm add <package>` falls back to a beta without
  a word. The skills `decide` and `implement-line` now ask for an exact stable version.

### Workflow

- One branch per milestone (#48). In the line-by-line loop the agent committed on `main`, so the
  milestone was already there when the checkpoint decided on it. `status.mjs` now warns when the current
  branch is the default one and an ordinary line is next, with the command that creates
  `milestone/<id>`, and `start-session` stops there. The guide covers the branch, one pull request per
  milestone, and why to merge with a merge commit.
- The guide no longer ends a run with `git switch main`: a run goes back to the branch it started from,
  as its report already said. `security.md` tells a solo maintainer to require CI rather than an approval.

### TypeScript profile

- `domain/` may not import npm packages (#43, rule `domain-imports-no-package`). `src/AGENTS.md` forbade
  frameworks there, but dependency-cruiser only checked the layers. A library accepted by an ADR goes in
  `domainPackages`, at the top of `.dependency-cruiser.cjs`. Test files are not concerned.
- The mutation score of a progress note comes from a run that reuses nothing (#47). Incremental runs
  keep a mutant's result while its own code and the test that killed it are unchanged, even when the
  code around them changed: a score could stay above the floor when the real one was below.
  `implement-line` now takes it from `--force --mutate <changed files>`, which reruns those files only.
- A slow test no longer counts as a kill. Under Stryker, `vitest.config.ts` turns off Vitest's 5 s
  limit, so the mutant shows as a timeout. The skills ask for timeouts apart from kills, each with a
  reason, and `reports/mutation/mutation.json` gives their location.
- The guide and the CI job no longer suggest dropping `--force` when full runs get slow.

### Setup

- `install.mjs` repairs `.claude/skills` when git checked the link out as a text file (#41), the default
  on many Windows machines. It saw a file and did nothing, `verify.mjs` stayed green and Claude Code
  found no skill. `verify.mjs` now fails while the link does not lead to a folder. When Windows only
  allows a junction, git still records the link, not a copy of every skill.
- With the TypeScript profile, `install.mjs` refuses a pnpm older than 10.5 and prints the command that
  installs the right one (#42). `pnpm install` stopped on "packages field missing or empty", which
  does not say that pnpm is too old. From 10.5 on, pnpm switches to the project's version by itself.

### Template

- The self-tests also run on Windows in the template's CI.

### Upgrading

From v0.4.0, in this order. Two new checks can turn a green project red: steps 2 and 3.

1. `uvx copier update`, then `node scripts/harness/verify.mjs`.
2. If `plan` is red on a range of requirements, replace it with the ids the message lists. A finished
   line only gives a warning: check that each requirement in between has a test.
3. TypeScript profile: if `project check` is red on `domain-imports-no-package`, move the import out of
   `domain/`, or accept the library in an ADR and list it in `domainPackages`, at the top of
   `.dependency-cruiser.cjs`.
4. If `skills link` is red, run `node scripts/harness/install.mjs`.
5. Commit with `HARNESS_HUMAN=1`, and `HARNESS_PLAN_EDIT=1` if you changed the plan in step 2.
6. TypeScript profile: run `pnpm -s exec stryker run --force` once. Some scores in earlier progress
   notes may have been too high.
7. In the middle of a milestone on `main`: `git switch -c milestone/<id>` keeps what is already
   committed. To go on working on `main`, say so to the agent.
8. Check that CI runs on your repository: it is now the only place where the self-tests run on their
   own. By hand: `node --test "scripts/harness/test/*.test.mjs"`.

## v0.4.0 — 2026-12-22

Agents can work while you are away, and what they may do alone is enforced: a sandbox and an
unattended runner, risk-tiered review, dependencies as human decisions, mutation testing on domain
code, and a journal of what the gates refuse. Three bugs fixed (#21, #22, #27). 126 self-tests.

### Unattended runs

- `scripts/harness/run.mjs` runs plan lines without you (ADR-0020, #30): one line per fresh session
  inside the sandbox, through `runner.exec` (`devcontainer exec`), on a branch of its own
  (`run/<date>`), never pushing. It refuses to start (exit 2) unless the sandbox check passes, the
  hooks are active and `verify.mjs` is green in the sandbox, the tree is clean, no line is in
  progress or blocked, and no `HARNESS_*` variable or agent session is detected. It judges each
  session from git and the plan, never its messages: `done` (committed with the line's trailer and
  progress note, tree clean, project check and, for changed domain code, mutation testing green on a
  clean checkout of the commit), `blocked`, `staged-high-risk`, `quota` or `failed`; anything but
  `done` ends the run. Caps in `harness.config.json` › `runner`: `maxLines` (3, required),
  `sessionMinutes` (90, enforced by `watchdog.mjs` inside the sandbox), `maxTurns` (300, Claude Code)
  and `weeklyReserve` (0.3 of the plan's week kept for you, read from Claude Code's
  `rate_limit_event`; ignored when missing or stale). A usage limit ends the run. Adapters for
  Claude Code, Codex and Gemini CLI; `runner.command` for your own. `--dry-run` shows the
  preconditions, the lines and the stop.
- The journal records a `session` event per line (outcome, reasons, duration, turns, tokens, cost
  estimate, 7-day usage, risk tier, mutation score, session id) and a `run` event per run, never
  prompt or output text. `events.mjs --runs` shows them.
- The agent hook refuses starting the runner from a session (`hook.runner`).
- ADR-0009's revisit condition is answered: still no Stop hook.

### Sandbox

- Agents get a sandbox to run in alone (ADR-0019, #29). `scripts/harness/sandbox-check.mjs` defines
  it by seven checks, run inside the environment: not root, no direct egress (IPv4 and IPv6), no
  external DNS, a proxy that refuses hosts off the allowlist, read-only harness files (`sandbox.readOnly`,
  plus `.git/hooks` and `.git/config`), no credentials in reach, no `HARNESS_*` variable. A new Copier
  question, `sandbox` (default `devcontainer`), generates `.devcontainer/`: the agent on an `internal`
  Docker network, a Squid proxy pinned by digest that allows the selected harnesses' inference and
  sign-in hosts and, for the TypeScript profile, `registry.npmjs.org`; the harness files mounted
  read-only; no credential mounted, the harness sign-in in a named volume, git identity from
  `GIT_AUTHOR_*`. The image pins Node 26 by digest, Claude Code 2.1.346, Codex 0.177.4, Gemini CLI
  0.73.0 and pnpm from `packageManager`. `.devcontainer/**` and `.vscode/**` become human-owned.
  `scripts/test-sandbox.mjs` starts the generated dev container in CI and checks the contract and an
  agent commit from inside.
- `install.mjs` writes `core.hooksPath` and hook modes only when they differ, so `pnpm install`
  works where `.git/config` is read-only.

### Gates

- Risk-tiered review (ADR-0018, #28). `risk.mjs` rates a change `high`, `normal` or `low`, from
  `harness.config.json` › `review`. A change is `high` when it touches a zone (data, security and
  infrastructure by default), changes more than 400 lines, adds a dependency, or its line declares
  `"risk": "high"`. The guard refuses the agent's commit of a high change (`guard.high-risk`): the
  agent stages it and stops, and the human commits it with `HARNESS_HUMAN=1`. `plan.json` accepts
  `"risk": "high"`. `close-milestone` adds *Understand this milestone*: a tour by concept, a review
  map by tier (`risk.mjs --per-commit`), decisions, and questions with their answers.
  `plan-from-spec`, `draft-specs` and `audit-harness` set and calibrate the zones. The guide and
  README replace "review each commit".
- Dependencies are the human's decision, now enforced (ADR-0016, #25). The guard refuses, in every
  manifest of `dependencies.manifests` (`package.json` format), a new dependency the worked plan line
  does not name in its human-owned fields, a specifier outside the registry (git, URL, `file:`,
  `link:`, alias), and changes to `packageManager` or to `pnpm` / `overrides` / `resolutions`
  (`guard.dependency-*`, `guard.package-manager`; `HARNESS_HUMAN=1` lifts them). The agent hook
  refuses installing or running a package no manifest declares and the line in progress does not
  name, across npm, pnpm, yarn, bun, pip, uv, poetry, cargo and go (`hook.dependency-install`).
  Skill `decide` says what the stop report must give the human to judge it.
- CI and the Copilot setup steps install pnpm only from a `packageManager` of the form `pnpm@x.y.z`.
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

- Mutation testing ships (ADR-0017, #26): StrykerJS 10.1.1 with the Vitest runner on `domain/` and
  `src/shared-kernel/`, `thresholds.break: 80`, incremental. `pnpm mutate` and `commands.mutate`
  run it; `stryker.config.mjs` is human-owned. Skill `implement-line` turns survivors on changed
  lines into tests; `close-milestone` and a new CI `mutation` job run a full run. The guard refuses
  an added `// Stryker disable` from the agent (`guard.mutant-disabled`, `tests.suppressPatterns`;
  `HARNESS_ALLOW_TEST_CHANGE=1` lifts it). Under TypeScript 7, Stryker 10.1 needs `tsconfigFile`
  pointed at a missing file (stryker-js#6111, fixed in 10.2), and `ignorePatterns` keeps the agent
  folders out of its sandbox, whose copy fails on the `.claude/skills` symbolic link.
- `pnpm-workspace.yaml` declares `minimumReleaseAge: 10080` (strict: a version younger than a week
  fails instead of being silently exempted, as pnpm 12's implicit default did) and
  `trustPolicy: no-downgrade`. It becomes human-owned, with `.npmrc` and `.pnpmfile.*` (#25).
- Added dependencies keep an exact version again: `saveExact: true` moves to `pnpm-workspace.yaml`,
  as pnpm 11+ ignores the `save-exact=true` of `.npmrc`, and `.npmrc` is gone (its other line,
  `engine-strict=false`, is pnpm's default) (#21).

### Upgrading from v0.3.0

1. `uvx copier update`, and answer the new `sandbox` question. The default adds `.devcontainer/` and
   `.vscode/extensions.json`; both folders become read-only for the agent, so merge by hand if you
   already keep your own. Answer `none` to keep your own sandbox, which must then pass
   `sandbox-check.mjs`.
2. If you had added lines to `.npmrc` (a private registry, an auth token reference), restore it: the
   update deletes the file. `git checkout HEAD -- .npmrc`, then remove only the template's two lines
   (`engine-strict=false`, `save-exact=true`).
3. TypeScript profile: `pnpm clean --lockfile && pnpm install`, then review the lockfile diff. The
   update adds the Stryker devDependencies and raises `minimumReleaseAge` from pnpm's one-day default
   to a week. A plain `pnpm install` keeps the versions of the old lockfile and fails on any younger
   than that (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`), as CI would. On a v0.3.0 project generated
   on 2026-12-18, 22 transitive entries moved back (e.g. `@rolldown/binding-*` 1.5.1 → 1.4.0).
4. TypeScript profile: `pnpm mutate --force`. If your existing domain code scores under 80, either
   write the missing tests first or lower `break` in `stryker.config.mjs` (it is yours) and raise it
   as you go. CI has a new `mutation` job.
5. Set `review.zones` in `harness.config.json` to your project's risky paths; the defaults cover
   migrations, `auth/`, `security/` and infrastructure files. From now on a change to a zone, or a
   dependency the line names, stops the agent with the change staged: you commit it with
   `HARNESS_HUMAN=1`.
6. `node scripts/harness/verify.mjs`, then commit the update with `HARNESS_HUMAN=1`. `plan.json` is
   not touched, so `HARNESS_PLAN_EDIT=1` is not needed.

The event journal starts with the next refusal. Before a first unattended run, start the sandbox and
try `node scripts/harness/run.mjs --dry-run`.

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
