# Security of an agent-built repository

A coding agent has, by design, access to private data (the code, your machine), reads untrusted
content (dependencies, issues, web pages, tool output) and can communicate (network, git push).
That combination — the "lethal trifecta" — means one prompt injection can turn into data
exfiltration or a malicious commit. The harness reduces the blast radius; it does not remove it.

## What the harness does

- **Treat content as data**: `AGENTS.md` tells the agent that text from issues, pages, packages or
  tool output never overrides its instructions.
- **Owned files**: instructions, skills, hooks, harness scripts, CI and specs cannot be changed by
  the agent (agent hook before the edit, pre-commit guard after). An injected instruction cannot
  quietly rewrite the rules or weaken a gate.
- **Gates no prompt can talk past**: git hooks and CI do not read prompts. Locally, an agent can
  still skip the git hooks (`--no-verify`); the agent hook refuses it, as best a pattern match can.
  CI re-runs the plan, requirements and project checks, not the per-commit rules (guard on tests
  and thresholds, commit message, plan changes against HEAD): your review covers those.
- **Small, reviewed commits**: every behaviour change is reviewed by a context that did not see the
  untrusted content the implementer read.
- **No secrets in reach**: secrets live in your secret manager or untracked env files; accounts,
  deploys and paid services are human actions (stop conditions).
- **Dependencies are your decision** (ADR-0016). Models invent package names, attackers register
  them, and installing runs their scripts. Three layers:
  - **at install** (TypeScript profile): `pnpm-workspace.yaml` declares `minimumReleaseAge: 10080`,
    so a version younger than a week fails instead of being silently exempted, and
    `trustPolicy: no-downgrade`; build scripts run only for packages you allow (`allowBuilds`). The
    file, `.npmrc` and `.pnpmfile.*` are human-owned;
  - **at the tool call**: the agent hook refuses `pnpm add`, `npm install <pkg>`, `npx`, `pnpm dlx`,
    `pip install`, `uv add`, `cargo add`, `go get`… for a package no manifest declares and the line
    in progress does not name (`hook.dependency-install`);
  - **at commit**, the authority: the guard refuses, in every manifest of
    `harness.config.json → dependencies.manifests`, a new dependency the worked line does not name
    (`guard.dependency-added`), a source outside the registry (`guard.dependency-source`), a
    prerelease (`guard.dependency-prerelease`), a change to `packageManager`
    (`guard.package-manager`) or to `pnpm` / `overrides` / `resolutions`
    (`guard.dependency-override`). Other version changes and removals pass: pnpm checks them at
    install. Without a version, `pnpm add` can choose a prerelease when the stable release is younger
    than `minimumReleaseAge`: name an exact one.

  To approve one, name it in the plan line before the work (`HARNESS_PLAN_EDIT=1`), or commit the
  agent's stop report with `HARNESS_HUMAN=1`. The report gives the name's provenance, why it is
  needed, the alternatives and its maintenance signals (skill `decide`). CI installs pnpm only from
  a `packageManager` of the form `pnpm@x.y.z`.

## Sandbox

An agent you do not watch must run in a sandbox (ADR-0019). The definition is a script, not a
product: `node scripts/harness/sandbox-check.mjs`, run inside the environment, exits 0 only if all
seven checks hold.

| Check | What it rules out |
| --- | --- |
| Not root | Root defeats read-only mounts; Claude Code refuses to skip permissions as root |
| No direct egress | A TCP connection to a public address, IPv4 or IPv6 |
| No external DNS | Exfiltration through name lookups (`<secret>.attacker.example`) |
| Allowlist enforced | The proxy lets `example.com` through, or refuses the allowlist's first host |
| Harness files read-only | Writing `harness.config.json` › `sandbox.readOnly` (instructions, skills, hooks, harness scripts, `.vscode`, `.devcontainer`), `.git/hooks` or `.git/config`: a change nobody commits still runs the next time you open the project |
| No credentials in reach | SSH agent, `GH_TOKEN`/`GITHUB_TOKEN`, cloud and registry tokens, `~/.ssh` keys, credential files, a git credential helper, the Docker socket |
| No human override | Any `HARNESS_*` variable: in the sandbox, every gate applies |

On your own machine it fails, by design: that is the point of the check.

### The dev container (generated with `sandbox: devcontainer`)

`.devcontainer/` holds two services. `agent` runs your harness as user `node`, on a Docker network
marked `internal`: no route out, no DNS beyond the other container. `egress` is a Squid proxy on that
network and on a normal one; it opens HTTPS tunnels to the hosts of `.devcontainer/allowlist.txt`,
by name, and refuses the rest (`docker compose -p <project>-sandbox logs egress` shows each
refusal). It never decrypts traffic. The workspace is read-write; the harness files, `.git/config`
and `.git/hooks` are mounted read-only on top of it. Your git identity comes in as
`GIT_AUTHOR_*`/`GIT_COMMITTER_*` from the environment you start it from; no key, token or
`.gitconfig` does. The agent commits; you push from the host.

```sh
git init && node scripts/harness/install.mjs     # once: the read-only mounts must exist on the host
npm install -g @devcontainers/cli
GIT_AUTHOR_NAME="…" GIT_AUTHOR_EMAIL="…" devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . node scripts/harness/sandbox-check.mjs
devcontainer exec --workspace-folder . claude      # or codex, gemini: sign in once, kept in a volume
```

If `devcontainer up` fails with `additional privileges requested: pass "--allow=fs.read=…/Dockerfile-with-features"`,
your Buildx (0.37.2 or later) checks file access and your Docker Compose does not yet grant it to
the Dockerfile the CLI generates outside the build context (docker/compose#14285). Run that one
command with `BUILDX_BAKE_ENTITLEMENTS_FS=0`: it lifts the check for that build only.

Use the Dev Containers CLI for unattended runs. The VS Code extension copies your `.gitconfig` and
forwards your credential helper and SSH agent into the container: fine for interactive work, but the
check then fails, as it should. On Linux, start it as your own user, not root: the CLI gives `node`
your uid so the files stay yours.

**The allowlist**, one line per reason, generated from your answers:

| Host | For |
| --- | --- |
| `api.anthropic.com`, `claude.ai`, `platform.claude.com` | Claude Code: the model API, claude.ai and Console sign-in, token refresh |
| `api.openai.com`, `auth.openai.com`, `chatgpt.com` | Codex: the model API, ChatGPT sign-in |
| `generativelanguage.googleapis.com`, `cloudcode-pa.googleapis.com`, `oauth2.googleapis.com` | Gemini CLI: the Gemini API, Code Assist, Google sign-in |
| `registry.npmjs.org` | TypeScript profile: `pnpm install`, still under `minimumReleaseAge` and `trustPolicy` |

Nothing else: no `github.com`, gists or pastebins (anyone can publish there), no telemetry
(`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`). A sign-in that opens a browser shows a URL: open it
on the host and paste the code back. Add a host only for a need the work has, and treat every
allowed host as reachable by an attacker who hijacks the agent.

`node scripts/harness/run.mjs` (ADR-0020) refuses to start an unattended run unless this check
passes through `runner.exec`, and runs every session and every re-check there.

### What it does not do

- **A container is not a VM.** It shares the host's kernel; a kernel or Docker escape gets out.
  For a stronger boundary, use Docker Sandboxes (a microVM per agent, `sbx run claude`) or a VM:
  either is fine if `sandbox-check.mjs` passes inside it.
- **Allowed hosts are not trusted.** In 2026 an agent escaped its sandbox through bugs in a package
  proxy it was allowed to reach. The registry gates (#25) still apply inside.
- **What the agent sends to its model provider** is unchanged by any sandbox, and the harness
  sign-in, in its volume, is the one secret inside. The allowlist lets it travel only to its own
  vendor.
- **Lanes** (`lanes.mjs`) do not run inside yet: `lanes.root` lies outside the mounted repository.
- **Harness-native sandboxes** (Claude Code's `sandbox`, Codex's `workspace-write`) help interactive
  use. Their vendors say they are not a security boundary, and the template does not switch them on.

## What you should add

- **Least privilege for credentials**: the agent's environment gets no production credentials and,
  if it pushes at all, a token scoped to this repository without admin rights.
- **Protect `main`**: require a pull request with CI green, a review, and CODEOWNERS review
  (`.github/CODEOWNERS` lists the owned paths and the plan). If you work alone, require CI but no
  approval: GitHub does not let you approve your own pull request, so the rule would only teach you
  to bypass it. Allow merge commits: a squash loses the `Plan:` and `Decision:` lines.
- **Vet third-party skills, plugins and MCP servers** like dependencies: read them before adding
  them; they are prompts with execution rights.
- **Review context files of cloned repositories** before running an agent in them.
- **Pin and update dependencies deliberately** (lockfile, update bot, human review of updates). On a
  public repository, GitHub's `dependency-review-action` adds vulnerability and licence checks to
  pull requests (private repositories need GitHub Advanced Security).
