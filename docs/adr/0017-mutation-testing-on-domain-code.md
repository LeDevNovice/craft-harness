# ADR-0017 — Mutation testing on domain code, with a human-owned floor

- **Status**: Accepted
- **Date**: 2026-12-20, updated 2026-12-24 (#47)

## Context
The skills relied on mutation testing "when the profile provides it", and the TypeScript profile
did not provide it. The gates check that tests exist, name requirements and are not skipped, not
that they would fail if the code were wrong. Agents write most of the tests, and a test that runs
code without checking its result passes every gate.

## Decision
The TypeScript profile ships StrykerJS with the Vitest runner, scoped to `domain/` and the shared
kernel, with `thresholds.break: 80`.
- `stryker.config.*` is an owned path (CODEOWNERS), and `commands.mutate` runs it without going
  through an agent-editable package script.
- The agent runs it when a line changes domain code, and writes a test for each survivor on the
  lines it changed. An equivalent mutant is a stop condition, and only the human disables it, with
  its reason. The guard refuses `// Stryker disable` from the agent (`guard.mutant-disabled`,
  `tests.suppressPatterns`).
- `close-milestone` and the CI `mutation` job run a full run (`--force`), and a line records the score
  of `--force --mutate <changed files>`. Incremental mode keeps a mutant's result while its own code
  and the test that killed it are unchanged, so a change elsewhere, even in the same file, leaves a
  score that is no longer true (reproduced: 87.5 % reported, 75 % real).
- Vitest's time limit is off under Stryker: a slow test then shows as a timeout, not as a kill.
- Stryker 10.1 needs `tsconfigFile` pointed at a missing file under TypeScript 7
  (stryker-js#6111, fixed in 10.2), and `ignorePatterns` for the agent folders, because its
  sandbox copy fails on the `.claude/skills` symbolic link.

## Options rejected
- A coverage threshold: generated tests inflate coverage without asserting anything.
- Mutation testing in pre-commit: too slow for every commit.
- A score without a gate: with no consequence, nothing makes an agent kill survivors.
- The TypeScript checker plugin: incompatible with TypeScript 7, and only a speed-up.

## Consequences
A line that changes domain logic costs seconds to minutes of mutation runs (on a project with 479
mutants: 23 s and 81 s for one file, 4 min 35 s for all, on two cores) and, often, one or two more
tests. The `break` floor is a human decision, raised as equivalent mutants get disabled with
reasons. Survivor data makes the test-first experiment in `assumptions.md` runnable.

## Revisit if
Full runs get slow (then diff-scoped runs, Google-style), or survivor data shows the agent's tests
are rarely weak (then drop the CI job for a milestone, the experiment in `assumptions.md`).
