# ADR-0018 — Risk-tiered human review: the human applies high-risk changes

- **Status**: Accepted
- **Date**: 2026-12-20

## Context
The guide asked the human to review every commit, with the same attention whatever the commit
touched, and nothing checked that it happened. Past a few agent commits a day, that becomes what
Thoughtworks calls human-in-the-loop theater: approval without evaluation. Checkpoints proved that a
milestone was done, but did nothing to help the human understand the code, which delegated work
erodes. The unattended runner (#30) would make both worse.

## Decision
- **A tier per change, deterministic.** `risk.mjs` computes it from `harness.config.json` › `review`
  (human-owned). A change is `high` when it touches a zone path, exceeds `maxChangedLines` (400,
  excluding `ignoreForSize`), adds a dependency, or its plan line declares `"risk": "high"`. It is
  `low` when every file is in `lowPaths`, and `normal` otherwise. Ties go up, and no model decides
  a tier.
- **The human applies `high`.** The guard refuses the agent's commit of a high change
  (`guard.high-risk`), and `HARNESS_HUMAN=1` lifts it. The agent stages the change, writes the
  progress note with the reasons, and stops (a stop condition). On a merge, only zone files changed
  by the resolution count: size, dependencies and declared risk were judged on each side.
- **`normal` and `low` keep the fresh-context reviewer.** At the checkpoint, the human reads
  `normal` changes through the understanding section and samples one `low` change.
- **Checkpoints rebuild understanding.** `close-milestone` adds a one-page *Understand this
  milestone* section: a tour by concept with `file:line`, a review map by tier, the decisions, and
  three to five questions with their answers below a separator. Nothing checks the answers.
- **Calibration from evidence.** `audit-harness` compares where problems landed with the zones.

## Options rejected
- Uniform per-commit human review: the theater described above.
- An LLM classifier as the authority: fallible and not deterministic. The reviewer may say a change
  looks riskier than its tier; the human decides whether to add a zone.
- A new human variable or plan status for review: `HARNESS_HUMAN` and a staged change already say
  "the human applies it".

## Consequences
A planned dependency or a migration costs the human one deliberate commit. The human reads less,
but reads where breakage is costly, and leaves each checkpoint able to explain the code. Lines over
400 changed lines stop and get split.

## Revisit if
Calibration shows a zone never produces problems, or problems cluster outside the zones, or the
runner's journal shows high-risk stops dominate unattended runs.
