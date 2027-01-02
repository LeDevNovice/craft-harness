# Architecture of the template

## Repository layout

```
copier.yml        questions, conditional files, post-copy message
template/         the generated project (Copier _subdirectory); files ending in .jinja are rendered
docs/             this documentation and the template's own ADRs
scripts/          test-template.mjs: generates every variant and runs its gates (used by CI)
```

## Layers of a generated project

| Layer | Nature | Files | Changed by |
| --- | --- | --- | --- |
| Instructions | advisory, always loaded | `AGENTS.md`, nested `AGENTS.md`, `CLAUDE.md` | human |
| Procedures | advisory, loaded on demand | `.agents/skills/*/SKILL.md` | human |
| Sources of truth | read when a line cites them | `docs/specs/`, `docs/requirements.md`, `docs/adr/`, `CONTEXT.md` | human (`CONTEXT.md`: agent may add terms) |
| State | read at every session start | `docs/plan/plan.json`, `docs/plan/progress/`, git history | agent (status, notes, progress) and human (structure) |
| Gates | deterministic, authoritative | `.githooks/`, `scripts/harness/`, CI | human |
| Adapters | deterministic, best effort, earlier | `.claude/settings.json`, `.codex/hooks.json`, `.gemini/settings.json`, `.github/workflows/copilot-setup-steps.yml` | human |
| Configuration | data for the gates | `harness.config.json` | human |

"Human-owned" is enforced three times: the agent hook refuses the edit, the pre-commit guard
refuses the commit, and CODEOWNERS with branch protection refuses the merge.

## Flows

### A session (sequential mode)

1. The adapter injects `status.mjs --no-check`; the agent runs `status.mjs` (skill `start-session`).
2. Unexplained changes → stop. Red → fix only. Gate, blocked line, unactivated hooks → stop. On the
   default branch with an ordinary line next → stop: each milestone has its own branch, merged after
   its checkpoint. No CI run on the pushed branch, asked through `gh` when it is there → tell the human.
3. `implement-line`: status `in_progress` → test list → red/green/refactor → `decide` for open
   choices → `verify.mjs` + the line's verification → `review-change` in a fresh context →
   status `done`, `progress/<id>.md` → one commit with the planned message and `Plan: <id>`.
4. Hooks re-check everything at commit; the session ends.

### Parallel lanes

1. The human gives independent lines `dependsOn` and `touches` (path globs).
2. `lanes.mjs ready` selects, in plan order, ready lines without a gate whose touches are disjoint
   from each other and from running lanes. A line without `touches` runs alone.
3. `lanes.mjs start <id>` creates a worktree outside the repository on branch `lane/<id>`. One
   agent per lane, fresh context, same loop as above (hooks run inside the worktree too).
4. `lanes.mjs finish <id>` merges `--no-ff --no-commit`, runs `verify.mjs` on the merged tree,
   commits, removes the worktree. Conflict or red → `git merge --abort` and a report; the lane
   agent merges the base branch into its lane and tries again.

### Checkpoints

A line with `humanGate` stops the agent. Skill `close-milestone` prepares the evidence pack and a
milestone-wide fresh review; only `HARNESS_HUMAN_GATE=<gate>` can mark the line done. A trial, after the
first usable slice, is a gate too, without an evidence pack: someone who has not seen the product uses it.

## The gates

| Script | Runs in | Refuses |
| --- | --- | --- |
| `guard.mjs` | pre-commit, `verify` | staged edits to owned paths; deleted, focused or skipped tests; tests that stop naming a requirement; removed threshold lines (owned files are left to the ownership rule); on a merge, only what the resolution changed; dependencies the worked line does not name, prereleases, sources outside the registry, `packageManager` and override changes; comments that disable a mutant (`tests.suppressPatterns`); high-risk changes (`review` zones, size, new dependency, declared `risk`) unless the human commits them |
| `plan-check.mjs` | pre-commit (`--staged`), `verify`, CI | duplicate or malformed ids; unknown statuses; missing fields; a range of requirement ids in an unfinished line; `dependsOn` forward or unknown; work started before its dependencies are done; overlapping lines in progress; structural edits, checkpoint closings and lines marked `provided` without the human variables (on a merge: only those made by the resolution) |
| `requirements-check.mjs` | pre-commit, `verify`, CI | a requirement cited by a finished line that is undefined or named by no test (owned files never count as coverage); finishing a line that `changes` a requirement while the tests naming it are older than its text. Warns when a delivered requirement changed after its tests (ADR-0021) |
| `commit-msg.mjs` | commit-msg | non-Conventional headers; missing `Plan:` trailer; a completing commit whose header differs from the plan; two lines completed at once; `feat`/`chore` commits that reference a line without completing it; `<id>a` trailers on anything but a non-completing `refactor:` |
| `agent-hook.mjs` | adapters (pre-tool-use) | edits and shell writes to owned paths and to the event journal; installing or running a package no manifest declares and the line in progress does not name; `--no-verify`, force push, history rewrites, `branch -D`, `clean -f`, hooks-path changes, `HARNESS_*` variables, project-specific forbidden commands |
| `events.mjs` | the human, skill `audit-harness` | nothing: summarises the event journal by rule (refusals, overrides, lines, actors) |
| `risk.mjs` | the agent before committing, skill `close-milestone` (review map), the human | nothing: prints the tier of the staged change or of a range, per commit with `--per-commit` |
| `sandbox-check.mjs` | inside the environment an agent will run in alone; the unattended runner before it starts | an environment that is not a sandbox (ADR-0019): root, direct egress, external DNS, a proxy that ignores the allowlist, writable harness files or `.git/hooks`/`.git/config`, credentials in reach, a `HARNESS_*` variable |
| `run.mjs` | the human, on the host (cron for a night run); never an agent (`hook.runner`) | starting unless the sandbox, the hooks, `verify` and the tree are ready; then judges each session from git and the plan (`done`, `blocked`, `staged-high-risk`, `quota`, `failed`) and ends the run on anything but `done` (ADR-0020) |
| `watchdog.mjs`, `runner-adapters.mjs` | `run.mjs`, inside the sandbox / on the host | nothing: the session's time limit; each harness's headless command and stream parser |
| `verify.mjs` | before every commit (agent), pre-push (`--push`) and CI (`--ci`) | the plan (without the comparison with HEAD), the requirements, the staged guard, the skills link of the Claude Code adapter and the project check; `--push` leaves out the guard, `--ci` replaces it with the harness self-tests |

Human variables: `HARNESS_HUMAN=1` (owned files, trailer-less commits), `HARNESS_PLAN_EDIT=1`
(plan structure), `HARNESS_HUMAN_GATE=<gate>` (close a checkpoint), `HARNESS_ALLOW_TEST_CHANGE=1`
(test or threshold change). They are an honour system locally, and `git commit --no-verify` skips
every local hook: the agent hook refuses it, as best a pattern match can. CI re-runs the plan and
requirements checks, the project check and the self-tests, but not the per-commit rules (guard,
`commit-msg`, plan changes against HEAD). On a shared repository, CODEOWNERS makes owned files and
`plan.json` need the owner's review; require a review on every pull request for the rest.

Every gate also appends one line to a local journal, `.git/common/harness/events.jsonl`, per refused
run and per run that a human variable let pass by lifting a problem: rule ids, paths, the plan line,
branch, head, a best-effort actor and session, and where the gate ran (`pre-commit`, `verify`,
`hook`…), never commands, diffs or messages. It is shared by the lane worktrees, never committed, and
fail-open: a gate behaves the same when it cannot be written. `events.mjs` summarises it for the
human and skill `audit-harness` (ADR-0015, `template/docs/harness/events.md`).

On a merge (a lane's `finish`, or a base branch merged into a lane), the guard and the staged plan
check judge only the merge resolution: a problem counts when it appears against `HEAD` and against
every merged parent. Each parent's commits already passed these gates when they were made, with any
human variable they carried, so a lane that holds a human-approved change integrates without that
variable. An owned file edited or a test bent while resolving a conflict is still refused, and so
is a structural plan edit when both parents changed the plan's structure.

## `harness.config.json` reference

| Key | Meaning |
| --- | --- |
| `plan`, `progressDir` | Plan file and progress notes folder |
| `planIdPattern` | Regex of line ids (`M\d+\.\d+`); a lowercase letter suffix marks preparatory refactors |
| `commitTypes` | Allowed Conventional Commit types |
| `requirements.file`, `.idPattern` | Requirements file and id regex (`REQ-\d{2,}`) |
| `tests.dirs` | Folders scanned for tests by the requirements check |
| `tests.filePattern` | Regex recognizing test files (guard and requirements check) |
| `tests.titlePattern` | Regex whose group 2 is a test title; `null` = id anywhere in a test file |
| `tests.skipPatterns` | Regexes of focused or skipped tests refused when added |
| `tests.suppressPatterns` | Regexes of comments that disable a mutant (`Stryker\s+disable`, `pragma: no mutate`), refused when added outside owned files |
| `ownedPaths` | Globs of human-owned paths (`**`, `*`, `?`) |
| `thresholds.files`, `.keywords` | Files where removing a line containing a keyword counts as weakening a threshold |
| `commands.check`, `.precommit` | Project check run by `verify`/`status`, fast check run by pre-commit |
| `commands.mutate` | Mutation testing of domain code, run by the agent when a line changes it and at checkpoints (not by `verify`: too slow for every commit) |
| `forbiddenCommands` | Extra `{ pattern, reason }` refused by the agent hook (deploys, secrets…) |
| `lanes.root`, `.branchPrefix` | Where lane worktrees go (`{repo}` = repository name; must be outside it) and their branch prefix |
| `events.enabled` | Record gate refusals and human overrides in the local event journal (default `true`) |
| `dependencies.manifests` | Manifests the dependency gate reads, in `package.json` format (default `package.json`, `**/package.json`) |
| `review.zones`, `.lowPaths`, `.maxChangedLines`, `.ignoreForSize` | Risk tiers (ADR-0018): zone paths and size make a change `high` (the human applies it); `lowPaths` only makes it `low` |
| `runner.harness`, `.command`, `.parser` | The harness the runner starts (`claude-code`, `codex`, `gemini-cli`), or a command of your own with the prompt appended and the parser to read its output |
| `runner.exec` | The prefix that runs a command in the sandbox (`devcontainer exec --workspace-folder .`) |
| `runner.maxLines`, `.sessionMinutes`, `.maxTurns`, `.weeklyReserve` | The caps (ADR-0020): lines per run (required), minutes and turns per session, share of the plan's week kept for you |
| `runner.branchPrefix`, `.prepare`, `.mutatePaths` | The run's branch; the install before the re-check on a clean checkout; the paths that make the runner re-run mutation testing |
| `sandbox.readOnly`, `.allowlist`, `.deniedHost` | The sandbox contract (ADR-0019): paths that must not be writable inside it, the allowlist whose first host must pass the proxy, the host it must refuse |
