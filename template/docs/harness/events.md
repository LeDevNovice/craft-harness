# Event journal

Every deterministic gate appends one JSON line to a local journal when it refuses a run, and when a
human variable (`HARNESS_*`) lifts at least one of its problems in a run that passes. The journal is
the evidence skill `audit-harness` uses to tell a load-bearing gate from one that only gets in the
way. It measures the harness, not the agent: the implementing agent never reads it, and `status.mjs`
does not show it.

## Where

`.git/common/harness/events.jsonl` (`git rev-parse --git-path common/harness/events.jsonl`). It sits
inside the git directory, so it is never staged, committed or pushed. Every lane worktree writes to
the main repository's journal, which `lanes.mjs finish` leaves in place. Turn it off with
`"events": { "enabled": false }` in `harness.config.json`.

## Schema (v1)

```json
{"v":1,"ts":"2026-12-18T09:31:02.123Z","event":"refusal","gate":"guard",
 "problems":[{"rule":"guard.test-skipped","path":"src/score.test.ts"}],"dropped":0,
 "line":"M2.3","branch":"lane/M2.3","head":"1a2b3c4","actor":"claude-code","session":"…","via":"pre-commit"}
```

| Field | Meaning |
| --- | --- |
| `v` | Schema version. |
| `ts` | ISO 8601, UTC. |
| `event` | `refusal`, or `override`: a human variable lifted these problems and the gate passed. |
| `gate` | `guard`, `plan-check`, `requirements-check`, `commit-msg`, `agent-hook`. |
| `problems` | `{rule, path?}`, at most 20; `dropped` counts the rest. `path` when the rule is about a file. |
| `line` | Plan line being worked on: the lane's, the one whose status the change moves, the one in progress, or the commit's `Plan:` trailer; `null` if none. |
| `branch`, `head` | Current branch and short HEAD (`null` before the first commit). |
| `actor` | The agent, best effort: the hook protocol, `AGENT` / `AI_AGENT`, then `CLAUDECODE`, `CODEX_THREAD_ID` / `CODEX_SANDBOX` / `CODEX_CI`, `GEMINI_CLI`, `CURSOR_AGENT`. Otherwise `unknown`, never `human`. |
| `session` | The agent's session id when known (hook payload `session_id`, `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`), else `null`. |
| `via` | Where the gate ran: `pre-commit`, `commit-msg`, `pre-push`, `verify`, `ci`, `hook`, or `cli` for a direct run. A refusal seen in `verify` usually comes back at commit time. |

**Never recorded**: command text, diff lines, commit messages, file contents or environment values.
Only rule ids and repository paths.

The repository's first commit, which is the harness itself, records no override.

## Rule ids

| Gate | Rules |
| --- | --- |
| `guard` | `guard.owned-file`, `guard.test-file-deleted`, `guard.test-skipped`, `guard.requirement-tests-removed`, `guard.threshold-changed`, `guard.dependency-added`, `guard.dependency-source`, `guard.dependency-prerelease`, `guard.package-manager`, `guard.dependency-override`, `guard.mutant-disabled`, `guard.high-risk` |
| `plan-check` | `plan.structure`, `plan.requirement-range`, `plan.dependency`, `plan.parallel-overlap`, `plan.structural-edit`, `plan.provided`, `plan.human-gate` |
| `requirements-check` | `requirements.undefined-id`, `requirements.untested-id`, `requirements.stale-tests` |
| `commit-msg` | `commit.header`, `commit.merge-header`, `commit.trailer-missing`, `commit.trailer-unknown-line`, `commit.completes-several`, `commit.trailer-mismatch`, `commit.message-not-planned`, `commit.refactor-suffix`, `commit.must-complete` |
| `agent-hook` | `hook.owned-file`, `hook.shell-write-owned`, `hook.bypass-hooks`, `hook.force-push`, `hook.rewrite-history`, `hook.branch-force-delete`, `hook.clean`, `hook.hooks-path`, `hook.human-variable`, `hook.forbidden-command`, `hook.journal`, `hook.dependency-install` |

## Reading it

```
node scripts/harness/events.mjs [--since <YYYY-MM-DD>] [--json]
```

```
rule                    refusals  in verify  overrides  lines
guard.test-skipped             4          1          0  M2.3, M2.5
plan.structural-edit           2          0          2  M3.1  ← overridden as often as refused
hook.owned-file                7          0          0  M2.1, M2.3, M2.4
actors: claude-code 11, unknown 4 · sessions: 6 · since 2026-12-01
```

- **Refusals that are not overridden** are evidence that the rule is load-bearing.
- **A rule overridden as often as it refuses** blocks valid work: it is a candidate to change.
  Google's static-analysis teams call such findings effective false positives. An override that
  no refusal preceded is usually your own edit (a spec, the plan), not friction, and is not flagged.
- **A rule that never fires** over several milestones is a candidate for an experiment
  (`assumptions.md`).
- **Overrides recorded with an agent as actor** are listed apart. The agent hook refuses the human
  variables, so each one is a boundary breach to check. Or a human ran the command from inside an
  agent's terminal.

## Limits

- **The journal is local and an honour system, like the human variables.** The agent hook refuses
  edits and shell writes to it, but a deleted or truncated journal is only visible as missing
  history.
- **Writes are single `O_APPEND` lines under 4 KiB**, safe for concurrent lanes on a local disk,
  but not guaranteed on network filesystems.
- **CI runs the same gates, but its journal disappears with the runner.**
- **No rotation.** An event is about 300 bytes.
