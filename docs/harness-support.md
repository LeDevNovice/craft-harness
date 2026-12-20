# Harness support

Checked against vendor documentation and changelogs in November 2026. Harnesses move fast: when
one changes, update the adapter and this page, and re-run `scripts/test-template.mjs`.

## The decision

The harness-independent core is what makes the template portable: `AGENTS.md` (AAIF standard),
`.agents/skills/` (Agent Skills standard), git hooks and CI. No adapter is required for correctness.

Adapters exist only where a harness offers something the core cannot: injecting `status.mjs` at
session start, refusing a forbidden edit or command *before* it happens (cheaper than a refused
commit), and a reviewer subagent. They are generated for the harnesses chosen at copy time.

- **First-class by default — Claude Code, Codex.** Claude Code has the richest hook surface and set
  the de-facto hook format; Codex is the origin of `AGENTS.md` and the most used alternative, with a
  compatible hook protocol.
- **Selectable with a hook adapter — Gemini CLI.** `.gemini/settings.json` points it at `AGENTS.md`
  and runs `agent-hook.mjs` before file and shell tools (ADR-0012).
- **Supported through the standards — DeepSeek Harness, Cursor, GitHub Copilot.** They read
  `AGENTS.md` and skills. Cursor imports `.claude/settings.json`
  hooks; its CLI's own hooks have open platform bugs, so no Cursor-specific file is generated.
  Copilot CLI also runs `.claude/settings.json` when it is generated (Claude Code or Cursor
  selected), and the Copilot cloud agent gets `.github/workflows/copilot-setup-steps.yml`, which
  activates the git hooks in its sandbox (ADR-0013). DeepSeek Harness and the Copilot cloud agent
  get no pre-tool-use refusals from the template: their gates are the git hooks and CI (ADR-0011
  for DeepSeek Harness).

## Matrix

| | Claude Code | Codex | DeepSeek Harness | Cursor | GitHub Copilot | Gemini CLI |
| --- | --- | --- | --- | --- | --- | --- |
| Instructions | `CLAUDE.md` (`@AGENTS.md`) | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` via `.gemini/settings.json` |
| Nested `AGENTS.md` | yes | yes (concatenated root → cwd) | yes | yes | yes | via settings |
| Skills | `.claude/skills` → `.agents/skills` | `.agents/skills` | `.agents/skills` | `.agents/skills` | `.agents/skills` | `.agents/skills` (native alias) |
| Session-start status | `SessionStart` hook | `SessionStart` hook | — | via import | CLI: `.claude/settings.json` when generated | — |
| Pre-tool-use refusals | `PreToolUse` (Edit, Write, Bash) | `PreToolUse` (Bash, apply_patch), after `/hooks` trust | — | `.claude/settings.json` import; Cursor `beforeShellExecution` payload also understood | CLI: `.claude/settings.json` when generated; cloud agent: — (git hooks active through setup steps) | `BeforeTool` (write_file, replace, run_shell_command), after trusting the project hooks |
| Fresh-context reviewer | `reviewer` subagent | `review-prompt.mjs \| codex exec -` | subagent | subagent / headless | headless | headless |
| Parallel lanes | `lanes.mjs` (or native worktrees) | `lanes.mjs` | `lanes.mjs` | `lanes.mjs` | `lanes.mjs` | `lanes.mjs` |
| Authority | git hooks + CI | git hooks + CI | git hooks + CI | git hooks + CI | git hooks + CI | git hooks + CI |
| In the dev container (`sandbox: devcontainer`) | CLI installed; proxy variables honoured (documented); sign-in in volume `claude-config` | CLI installed; proxy variables honoured by its HTTP clients; sign-in in `codex-home` | not installed: add it to the Dockerfile | not installed: add `cursor-agent` to the Dockerfile | cloud agent: runs on GitHub, with GitHub's own firewall; CLI not installed | CLI installed; proxy variables honoured; sign-in in `gemini-home` |
| Unattended runner (`run.mjs`) | `claude -p --output-format stream-json --verbose --permission-mode bypassPermissions --permission-prompts none --max-turns N`; usage, cost estimate, 7-day gauge, usage limit | `codex exec --json --sandbox danger-full-access --skip-git-repo-check --dangerously-bypass-hook-trust`; tokens, usage limit | — (`runner.command` for your own) | — | — (the cloud agent has its own runner) | `gemini -p --approval-mode yolo --output-format stream-json --skip-trust`; tokens, quota error, exit 53 = turn limit |
| Journal `actor` / `session` | `claude-code` (`CLAUDECODE`, hook protocol) / payload `session_id`, `CLAUDE_CODE_SESSION_ID` | `codex` (`apply_patch`, `CODEX_THREAD_ID`) / payload `session_id`, `CODEX_THREAD_ID` | `unknown` unless `AGENT`/`AI_AGENT` is set | `cursor` (`beforeShellExecution`, `CURSOR_AGENT`) / payload `conversation_id` | `AI_AGENT` when set, else `unknown` | `gemini-cli` (`BeforeTool`, `GEMINI_CLI`) / payload `session_id` |

## Notes per harness

**Claude Code.** `CLAUDE.md` imports `AGENTS.md` rather than relying on the AGENTS.md fallback:
the import works on every version and keeps a place for Claude-only notes; the fallback applies
only when no `CLAUDE.md` exists. Hooks use exit code 2 with the reason on stderr. Mods (Claude
Code's harness middleware) are not used: they customize the user's harness, not the repository's
rules.

**Codex.** Reads `AGENTS.md` from the git root down to the working directory (32 KiB default cap)
and skills from `.agents/skills`. Project hooks load only from trusted project layers and are tied
to their hash: run `/hooks` once to trust them, and again after a template update changes them.

**DeepSeek Harness.** Developer preview. Loads `AGENTS.md` from the project root down and skills
from `.agents/skills` (also `.dsh/skills`); the agent runs `status.mjs` itself at session start, as
`AGENTS.md` asks. No adapter is generated (ADR-0011): its Claude Code hooks bridge is experimental,
must be mounted by hand with a process-wide `configPath`, matches DeepSeek's own tool names (`bash`,
`str_replace_editor`) and injects only JSON `additionalContext` at session start, so the Claude Code
hook file did nothing there.

**Cursor.** Reads `AGENTS.md` and project skills; imports Claude Code hooks when "Include
Third-Party Plugins, Skills, and Other Configs" is on (the default). `agent-hook.mjs` also answers
Cursor's native `beforeShellExecution` JSON protocol if you wire it yourself.

**GitHub Copilot** (coding agent, CLI, code review) reads `AGENTS.md` and `.agents/skills`. Copilot
CLI also reads the repository's `.claude/settings.json`: it reports Claude tool names (`Edit`,
`Write`, `Bash`) to PascalCase hooks, its edit tools pass `path` (read by `agent-hook.mjs`), and it
fails closed when a hook errors, so the hook commands fall back to the git root when
`CLAUDE_PROJECT_DIR` is unset. The cloud agent works in a fresh clone where git hooks are not
active by default. `.github/workflows/copilot-setup-steps.yml`, which GitHub runs before the agent
starts once it is on the default branch, installs the dependencies and runs `install.mjs`, so the
same pre-commit, commit-msg and pre-push gates apply there. The cloud agent also loads
`.github/hooks/*.json`; the template ships none (ADR-0013).

**Gemini CLI** reads `AGENTS.md` through `context.fileName`, and skills from `.agents/skills`, its
generic alias for `.gemini/skills`. Project hooks are on by default since v0.26.0: the `BeforeTool`
hook runs `agent-hook.mjs` on `write_file`, `replace` and `run_shell_command`, and exit code 2
blocks the call with the reason. Gemini fingerprints project hooks: review and accept them once,
and again after a template update changes them. No session-start hook: Gemini injects only JSON
`additionalContext`, and `AGENTS.md` already makes the agent run `status.mjs`.

The event journal (`docs/harness/events.md`, ADR-0015) names the agent behind a refusal from the
hook protocol, then from the `AGENT` / `AI_AGENT` convention, then from each harness's own
environment markers, as agent-detection libraries list them. A harness that sets none is recorded
as `unknown`, never as a human.

The sandbox (ADR-0019) reaches the network only through an HTTPS proxy, so a harness works inside
it only if its CLI honours `HTTPS_PROXY`. Claude Code documents it, with its network requirements:
the allowlist takes the hosts those requirements mark as needed for inference and sign-in, and
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` drops the optional telemetry hosts. Codex's HTTP clients
and Gemini CLI read the standard proxy variables too. Their hosts come from each vendor's
documentation: `api.openai.com`, `auth.openai.com` and `chatgpt.com` for Codex with ChatGPT sign-in;
the Gemini API, Code Assist (`cloudcode-pa.googleapis.com`) and Google's token endpoint for Gemini
CLI. The integration test starts each CLI and checks that the proxy opens a tunnel to each of these
hosts; a sign-in and a model answer need your account, so check them once by hand after
`devcontainer up`, and add a host to the allowlist if one is missing.

The unattended runner (ADR-0020) starts each harness headless inside the sandbox and reads back
only usage, the session id and whether the session ended on a usage limit, never message text.
Claude Code: its CLI reserves bypass mode for sandboxes without open internet access, which the dev
container is; the project's `PreToolUse` hook still refuses before permissions apply, and
`--permission-prompts none` denies anything that would wait for a person. Not `--bare`, which skips
the project's hooks and the plan sign-in. Its `rate_limit_event` carries the plan's 5-hour and
7-day utilization in `rate_limit_info.unifiedWindows`, not yet in the SDK's declared types: the
runner uses it when present and recent, and ignores it otherwise. A rate-limit error keeps the
result's `subtype: "success"`, with `is_error`. Codex: `danger-full-access` because the container is
the sandbox; `--dangerously-bypass-hook-trust` because the project hooks are human-owned and
read-only there, and nobody is present to run `/hooks`. Gemini CLI: `--skip-trust`, without which an
untrusted folder silently falls back to the default approval mode. The integration test
(`scripts/test-sandbox.mjs`) runs two lines through `devcontainer exec` with a scripted agent, then
starts each real CLI signed out and checks that the runner judges the session failed with the
harness's own reason. A signed-in check, two `done` lines and a stop at the cap, is yours to run
once per harness with a plan of three trivial lines.

Mutation testing (TypeScript profile) has no harness-specific part: the agent runs the `mutate`
command of `harness.config.json` like any other command, and the guard and CI do the rest.

## Adding a harness

1. Point it at `AGENTS.md` and `.agents/skills` (symlink if it needs another path).
2. If it has pre-tool-use hooks, call `node scripts/harness/agent-hook.mjs` with the payload on
   stdin; extend the hook's payload parsing if the shape differs, and add a test to
   `scripts/harness/test/agent-hook.test.mjs`.
3. Add the choice to `copier.yml`, the adapter files with an `_exclude` condition, and a row here.
