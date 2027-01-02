# ADR-0021 — A plan line names the delivered requirements it changes

- **Status**: Accepted
- **Date**: 2027-01-02

## Context
On a real project, a play test reversed a delivered requirement. Two rules got in the way (#53).
`requirements-check` only asks that a test name the id, so the test of the old rule reported the new one
as covered. And the agent must stop when a test contradicts a requirement, which is right for a stable
rule and blocks a legitimate rewrite.

## Decision
- **A human-owned field, `changes`**, lists the delivered requirements whose rule the line changes. It is
  the only permission to rewrite a contradicting test. Session, reviewer and gates all read it.
- **A warning** when the text of a delivered requirement differs from what it was at the last commit that
  changed a test file naming it. Formatting is ignored. Git is the only record: no stored hash to maintain.
- **A refusal** (`requirements.stale-tests`) in one case: finishing the line that `changes` the
  requirement while that is still true.
- **`Same-rule: <id>`**, a commit trailer, for a text that says the same thing in other words. Without a way
  to clear it, the warning would stay and people would learn to ignore it.

## Options rejected
- A new id for the new rule: the old one would stay cited by finished lines, with its tests.
- Refusing every outdated test: a human who fixes a sentence would block the next unrelated commit.
- Comparing the test bodies: it needs a parser per language, and the core has none (ADR-0004).

## Consequences
The check is a hint. Any change to a test file that names the id clears it, a reformatting included, and
a shallow clone (CI) has no history to compare. The fresh-context reviewer, told which requirements
change, judges the tests themselves.

## Revisit if
Warnings are mostly cleared with `Same-rule`, or a stale test reaches a checkpoint although its file had
changed.
