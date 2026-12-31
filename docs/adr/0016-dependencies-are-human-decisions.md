# ADR-0016 — Dependencies are human decisions, enforced at install, at the tool call and at commit

- **Status**: Accepted
- **Date**: 2026-12-18

## Context
`AGENTS.md`, skill `implement-line` and skill `decide` say that adding a dependency is the human's
decision; no gate enforced it. Models recommend packages that do not exist, and attackers register
those names (slopsquatting); installing runs a package's scripts before any commit, as the 2026
Shai-Hulud campaigns showed. The TypeScript profile relied on pnpm's implicit release-age default,
which silently exempts a too-young version instead of failing; the files holding pnpm's defences were
agent-editable; and CI installed whatever `packageManager` said.

## Decision
Three layers, the commit gate as the authority (ADR-0001):
- **Install time** (TypeScript profile): `minimumReleaseAge: 10080` declared, so strict, and
  `trustPolicy: no-downgrade` in `pnpm-workspace.yaml`; that file, `.npmrc` and `.pnpmfile.*` are
  owned paths.
- **Tool call**: the agent hook refuses adding or running a package that no manifest declares and
  the line in progress does not name (`hook.dependency-install`), across npm, pnpm, yarn, bun, pip,
  uv, poetry, cargo and go commands. A heuristic, like the other shell rules.
- **Commit**: the guard compares each staged manifest (`dependencies.manifests`, `package.json`
  format) with HEAD and refuses a new name the worked line does not name, a source outside the
  registry, a prerelease (pnpm falls back to one when the stable release is younger than
  `minimumReleaseAge`, #44), and changes to `packageManager`, `pnpm`, `overrides` or `resolutions`; `HARNESS_HUMAN=1`
  lifts them. "Named" means the exact name as a whole word in the line's human-owned fields, never
  in `notes`. Other version changes and removals pass: pnpm checks them at install.
- CI installs pnpm only from `pnpm@x.y.z`. The stop report gives the human provenance, need,
  alternatives and maintenance signals, so approving is a judgement.

## Options rejected
- Instructions only: they were already there.
- Registry lookups in the gate: not offline or deterministic, and a slopsquatted name exists once
  registered; age and trust are pnpm's job at install.
- Owning `package.json`: it would block every planned dependency and every script change.

## Consequences
An unplanned dependency costs one stop report and one human decision, recorded in the plan diff or
as an override in the journal. Other manifest formats come with the profile that needs them.

## Revisit if
A registry offers verifiable provenance for every package the project uses, or the plan-naming rule
blocks more valid work than it catches (`events.mjs`: `guard.dependency-added` overridden as often
as refused).
