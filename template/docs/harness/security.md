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
    (`guard.dependency-added`), a source outside the registry (`guard.dependency-source`), a change
    to `packageManager` (`guard.package-manager`) or to `pnpm` / `overrides` / `resolutions`
    (`guard.dependency-override`). Version changes and removals pass: pnpm checks them at install.

  To approve one, name it in the plan line before the work (`HARNESS_PLAN_EDIT=1`), or commit the
  agent's stop report with `HARNESS_HUMAN=1`. The report gives the name's provenance, why it is
  needed, the alternatives and its maintenance signals (skill `decide`). CI installs pnpm only from
  a `packageManager` of the form `pnpm@x.y.z`.

## What you should add

- **Sandbox the agent**: run it with OS-level sandboxing or in a container or VM with network access
  limited to the package registries and documentation it needs. Most harnesses ship a sandbox
  mode; turn it on.
- **Least privilege for credentials**: the agent's environment gets no production credentials and,
  if it pushes at all, a token scoped to this repository without admin rights.
- **Protect `main`**: require CI and a review on every pull request, and CODEOWNERS review
  (`.github/CODEOWNERS` lists the owned paths and the plan).
- **Vet third-party skills, plugins and MCP servers** like dependencies: read them before adding
  them; they are prompts with execution rights.
- **Review context files of cloned repositories** before running an agent in them.
- **Pin and update dependencies deliberately** (lockfile, update bot, human review of updates). On a
  public repository, GitHub's `dependency-review-action` adds vulnerability and licence checks to
  pull requests (private repositories need GitHub Advanced Security).
