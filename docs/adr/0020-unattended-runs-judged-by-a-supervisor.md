# ADR-0020 — Unattended runs: a supervisor judges each session, still no Stop hook

- **Status**: Accepted (answers the revisit condition of ADR-0009)
- **Date**: 2026-12-20

## Context
The loop was built for unattended work (one plan line per fresh session, a progress note as the
handoff, gates the model cannot talk past), but a human still started every session. ADR-0009
rejected a Stop hook and named the missing piece: "Unattended runs need a completion guarantee". A
`while` loop around `claude -p` does not give one. Nothing says when to stop; a session's final
message ("all done, tests green") cannot be trusted; and with a Claude plan, headless sessions draw
on the same weekly limit as the human's own work.

## Decision
- **A supervisor on the host, sessions in the sandbox.** `scripts/harness/run.mjs` runs on the host
  and starts each session through `runner.exec` (`devcontainer exec`, ADR-0019), so the agent cannot
  edit, kill or fool the process that judges it. A watchdog inside the sandbox bounds each session.
  The agent hook refuses `run.mjs` (`hook.runner`): a session does not start sessions.
- **It refuses to start** (exit 2) unless `sandbox-check.mjs` passes through the prefix, the git
  hooks are active there, `verify.mjs` is green there, the tree is clean, no line is in progress or
  blocked, no `HARNESS_*` variable is set, and no agent session is detected.
- **One line per fresh session, chosen deterministically** (`readyLines`); it stops before a
  `humanGate`, an empty or complete plan, the line cap, or the weekly reserve. The prompt is fixed
  text plus the line's human-owned id and message.
- **The outcome comes from git and the plan, never from the session's words.** `done` needs the
  line done at HEAD, commits whose `Plan:` trailers are that line (the last one exactly), its
  progress note committed, a clean tree, no other line changed, and the project check (plus
  mutation testing when the line changed code in `runner.mutatePaths`) passing on a clean checkout
  of the commit, outside the workspace. Otherwise `blocked` (with notes, clean tree),
  `staged-high-risk` (only staged changes, `risk.mjs` says `high`, progress note staged), `quota`
  (the harness stopped on a usage limit), or `failed`. Anything but `done` ends the run.
- **Caps.** `runner.maxLines` is required, with no unlimited value (3 by default). Each session has a
  wall-clock limit (`sessionMinutes`) and, for Claude Code, `--max-turns`. Claude Code's stream
  carries the plan's 7-day utilization (`rate_limit_event`); no new line starts once it reaches
  `1 − weeklyReserve` (0.3 kept for the human). A missing, malformed or stale reading is ignored, and
  the line cap still holds. A usage limit ends the run; nothing waits for a reset.
- **Its own branch, no push.** The run works on `run/<run-id>` from the current HEAD; the human
  reviews by risk tier and fast-forwards it, or deletes it.
- **Evidence in the journal.** Each session adds a `session` event (outcome, reason codes, duration,
  turns, tokens, cost estimate, 7-day gauge, risk tier, mutation score, session id) and each run a
  `run` event, never prompt or output text. `events.mjs --runs` shows them.
- **Adapters** for Claude Code (`-p --output-format stream-json --permission-mode bypassPermissions
  --permission-prompts none`, not `--bare`, which skips the project's hooks), Codex (`exec --json
  --sandbox danger-full-access`; the project hooks are read-only and human-owned in the sandbox,
  so they run without per-machine trust) and Gemini CLI (`-p --approval-mode yolo --output-format
  stream-json --skip-trust`). `runner.command` takes any other command, the prompt appended.

## Options rejected
- A Stop hook that blocks on a dirty tree: the same context keeps pushing against its own stop
  conditions, which is what ADR-0009 refused.
- Retrying a failed line in a fresh session (the Ralph loop): a failed line says something about the
  plan or the spec, and the human sees it first.
- Parallel lanes, or continuing past a non-`done` line onto independent ones: later, with data from
  the journal.
- Waiting for a usage reset: the weekly one can be days away, and the window is shared with the human.

## Consequences
A night's run gives the human at most `maxLines` lines on a branch, each with its evidence, and a
reason for every stop. The runner catches leftovers and mistakes, not a session that tampers with
the sandbox's toolchain on purpose: CI, on the pushed commits, still decides. The defaults (3 lines,
90 minutes, 300 turns, 30 % reserve) are guesses that the journal will calibrate.

## Revisit if
The journal shows most runs stop on `failed` for reasons a retry would fix, or lines are routinely
independent enough to run in lanes, or a harness gains a supervisor API that makes the exec prefix
unnecessary.
