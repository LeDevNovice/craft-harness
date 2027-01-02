# Harness assumptions register

Every component of the harness encodes an assumption about what the model cannot yet do reliably on
its own. Assumptions go stale as models improve, so each one is written down with the signal that
shows it still holds and the experiment that would let you drop it. Skill `audit-harness` walks this
table; you decide.

Signals named by rule id are counted in the local event journal: `node scripts/harness/events.mjs`
(see `events.md`). A rule whose refusals are mostly overridden blocks valid work; a rule that never
fires over several milestones is a candidate for an experiment.

| Component | Assumption | Signal it is load-bearing | Experiment to drop or relax it |
| --- | --- | --- | --- |
| One plan line per session, fresh context | Long sessions degrade: context fills, early instructions fade, failed attempts pollute | Lines finished in one session without rework; rework when sessions run long | Run two consecutive small lines in one session on a throwaway branch; compare review findings |
| `status.mjs` at session start | A new session does not know where the work stands | Agent starts on the right line without exploring | Start a session without it; count exploratory tool calls |
| Plan in JSON, agent edits `status`/`notes` only | Agents rewrite or reorder a Markdown task list, declare victory early | `plan.structural-edit`, `plan.structure`, `plan.dependency` refusals; lines skipped or merged | None advised: costs nothing |
| Planned commit message, `Plan:` trailer | Without a fixed unit, scope drifts and history stops being reviewable | `commit.must-complete`, `commit.completes-several`, `commit.message-not-planned` refusals | Relax to "trailer only" for one milestone |
| Test-first loop (skill `implement-line`) | Tests written after code mirror the code, not the requirement | Review finds tests asserting copied values | Compare mutation scores (`commands.mutate`, progress notes) of lines done test-first vs test-after |
| Mutation testing on domain code (TypeScript profile) | Agents write tests that run code without checking its result | Survivors found during a line and then killed (progress notes); review findings about weak assertions; `guard.mutant-disabled` refusals | Remove the CI `mutation` job for a milestone; compare the full-run score at the checkpoint |
| Pre-commit guard on tests and thresholds | Under pressure to pass, agents delete, skip or bend tests | `guard.test-skipped`, `guard.test-file-deleted`, `guard.requirement-tests-removed`, `guard.threshold-changed` refusals; special-casing found in review | None advised: reward hacking is measured in current models |
| Risk tiers, the human applies `high` (`risk.mjs`, `guard.high-risk`) | A human cannot review every agent commit with real attention; attention must go where breakage is costly | Problems found in `high` commits vs others; sampled `low` commits clean; `guard.high-risk` refusals | Move one zone to `normal` for a milestone and compare fixes and findings |
| Dependency gate (pnpm settings, agent hook, guard) | Agents add dependencies silently, including invented names an attacker can register | `guard.dependency-added`, `hook.dependency-install` refusals not overridden; overrides with no stop report | Let one milestone run with the hook rule off and compare unplanned installs caught at commit |
| Requirements check | Without traceability, cited rules go untested | `requirements.untested-id`, `requirements.undefined-id` refusals | Drop if review never finds an untested requirement over two milestones |
| Fresh-context reviewer (skill `review-change`) | A model grading its own work approves its own mistakes | `BLOCK` verdicts that led to real fixes | Skip review on `refactor:`/`docs:` lines for a milestone; then on small `feat:` lines |
| Review limited to categories 1–5 | Unbounded review drives over-engineering | Findings stay actionable | Widen categories if real defects reach checkpoints |
| Skill `decide` and `Decision:` lines | Agents pick their first idea silently | Decisions that a reviewer or the human would have challenged | Drop the two-option rule if decisions are consistently sound |
| Unattended runner judges sessions from git and the plan (`run.mjs`) | A session's own report of success cannot be trusted, and a failed line says something about the plan | `failed` sessions whose session text claimed success (read in the transcript); `blocked` notes that changed the plan (`events.mjs --runs`) | Raise `runner.maxLines` once several runs end at the cap with every line `done`; lower `sessionMinutes` to what `done` lines actually take |
| Sandbox (`sandbox-check.mjs`, `.devcontainer/`) | An agent left alone can be hijacked by content it reads, and then uses whatever the environment lets it reach | Refusals in the proxy log (`docker compose logs egress`) for hosts the work did not need; read-only errors on harness files | None advised while agents run unattended: harness-native sandboxes are not a boundary by their vendors' account |
| Human-owned files + agent hook | Agents "fix" a spec or a gate instead of the code | `hook.owned-file`, `hook.shell-write-owned`, `guard.owned-file` refusals that were not overridden | None advised: the boundary is the point |
| Stop conditions | Agents push through ambiguity and produce plausible wrong code | Useful stop reports; few false stops | Remove a condition that only produces false stops |
| Specs drafted as sourced proposals (skill `draft-specs`) | Drafting from a brief, a model fills the gaps with plausible inventions and writes vague or untestable rules | Statements you strike or rewrite at adoption; questions whose answer changed the specs | Draft the next specs from the same material without the source and question rules; count what you strike |
| Size estimated before the code (skills `plan-from-spec`, `start-session`) | Agents start a line too large to review, and find out once it is written | Lines split before the code; `guard.high-risk` refusals for size that still happen, compared with the estimate and the number of requirements cited | Drop it if estimates are no better than chance. Add an automatic threshold only if several projects show what predicts the size |
| Human checkpoints | The plan needs product feedback the agent cannot get | Plans changed after a checkpoint | Space checkpoints further apart |
| Parallel lanes off by default | Parallel writers make conflicting implicit decisions | Integration conflicts, rework after merge | Run two declared-independent lines in lanes and measure rework |
| Short `AGENTS.md` (≈ 100 lines) | Long context files lower success and raise cost | Rules followed; none ignored | Move rarely used rules into skills or nested files |
