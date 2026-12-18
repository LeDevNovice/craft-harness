# ADR-0015 — Local event journal for gate refusals and overrides

- **Status**: Accepted
- **Date**: 2026-12-18

## Context
ADR-0001 accepts that some valid work is refused and needs a human override, and says the audit
measures that friction; ADR-0008 asks the audit to remove components on evidence. Nothing recorded
the evidence: a refusal printed to stderr and was gone, and a human variable silently dropped the
problems it lifted. The assumptions register named refusals as signals that existed nowhere, so
every audit rested on memory.

## Decision
Every gate (guard, plan check, requirements check, commit-msg, agent hook) appends one JSON line per
refused run, and per run that a `HARNESS_*` variable let pass by lifting at least one problem, to
`.git/common/harness/events.jsonl`. Problems carry stable rule ids. The journal keeps rule ids,
paths, the plan line, branch, head, a best-effort actor and session, and where the gate ran; never
command text, diffs, messages or file contents. Writing is fail-open and silent: a gate's exit code
and output are the same with or without the journal. The agent hook refuses writes to it.
`events.mjs` summarises it for the human and for skill `audit-harness`; `status.mjs` does not show
it, so the implementing agent never sees counts.

## Options rejected
- Stderr only: nothing to count.
- A committed file: merge conflicts between lanes, noise in every diff, and the agent would commit
  to it.
- Exporting to OpenTelemetry or a service: a dependency and a destination outside the machine
  (ADR-0004).
- Recording passing runs: denominators already come from git (commits per `Plan:` trailer, lines per
  plan).

## Consequences
The audit can classify rules by data: refused and not overridden (load-bearing), overridden as often
as refused (harmful), never firing (idle). Overrides attributed to an agent surface as breaches.
The journal is local and as trustworthy as the human variables: CI does not keep one.

## Revisit if
Several people share the work and need one view (then a server-side record, with #10's CI replay),
or a real journal grows large enough to need rotation.
