Harness output the runner's parsers read (`runner-adapters.test.mjs`).

- `*.recorded.*` were recorded from the real CLIs pinned in `.devcontainer/Dockerfile`, without a
  sign-in (Claude Code 2.1.346, Codex 0.177.4).
- The others are built on the shapes those CLIs emit: Claude Code's `result` and `rate_limit_event`
  (`rate_limit_info.unifiedWindows`), Codex's `thread.started` / `turn.completed` / `turn.failed`,
  Gemini CLI's `init` / `result` with `stats`. Replace one with a recording when you have it.
