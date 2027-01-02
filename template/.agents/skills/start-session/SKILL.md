---
name: start-session
description: Get oriented before touching code — read the harness status, refuse to build on unexplained changes, restore green first, and state what the next plan line asks. Use as the first action of every session, after any context reset or compaction, and when unsure where the project stands.
---

# Start a session

1. Run `node scripts/harness/status.mjs` and read all of it: branch, uncommitted changes, last
   commits, next plan line, last progress notes, result of the green check.
2. **Uncommitted changes you did not make in this session**: do not build on them. Report them and
   stop — a previous session may have stopped mid-way on purpose.
3. **Repository not green**: the session's task is to make it green again with a `fix:` commit whose
   `Plan:` trailer names the line that broke it. Nothing else.
4. **Next line has a `humanGate`, is `blocked`, or none is ready**: stop and report. For a trial (a gate
   before the end of the milestone), say how to start the product and which assumptions to watch, without
   explaining how to use it.
5. **Git hooks not active** (`status.mjs` says so): stop and ask the human to run
   `node scripts/harness/install.mjs`. You never change the hooks path yourself.
6. **On the default branch** (`status.mjs` warns: `DEFAULT BRANCH`): stop before writing code, and give
   the human the command it prints. Go on only if the human has said to work on that branch.
7. **CI never ran, or its last run failed** (`NO CI RUN`, `CI, last run`): tell the human now, then go
   on. What passes here may not pass there, and nobody else is told.
8. **The line looks too large**: before writing code, estimate its changed lines, tests included, against
   `review.maxChangedLines` of `harness.config.json`; the size of finished lines is the best guide. If it
   would clearly go over, stop and propose the split: two or more lines, each with its message, its
   requirements and its verification. The human changes the plan, or tells you to go on.
9. Otherwise state in two or three sentences: what the line asks, which requirements and spec
   sections it cites, and what "verified" will mean for it. Then load skill `implement-line`.

Keep the context small: read only the spec sections and requirements the line cites, and only the
code it touches. Exploration that needs many files goes to a read-only subagent, which returns a
summary.
