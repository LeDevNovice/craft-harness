# Template decisions

Decisions about the template itself (generated projects get their own `docs/adr/`).

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-advisory-instructions-deterministic-gates.md) | Advisory instructions, deterministic gates | Accepted |
| [0002](0002-open-standards-as-the-single-source.md) | Open standards as the single source | Accepted, amended by 0012 |
| [0003](0003-which-harnesses-get-adapters.md) | Which harnesses get adapters | Accepted, amended by 0011, 0012 and 0013 |
| [0004](0004-language-agnostic-core-in-zero-dependency-node.md) | Language-agnostic core in zero-dependency Node | Accepted |
| [0005](0005-sequential-by-default-opt-in-parallel-lanes.md) | Sequential by default, opt-in parallel lanes | Accepted |
| [0006](0006-fresh-context-review-bounded.md) | Fresh-context review, bounded | Accepted |
| [0007](0007-copier-for-generation-and-updates.md) | Copier for generation and updates | Accepted |
| [0008](0008-assumptions-register-and-harness-audits.md) | Assumptions register and harness audits | Accepted |
| [0009](0009-no-stop-hook-forcing-a-green-gate.md) | No Stop hook forcing a green gate | Accepted |
| [0010](0010-one-progress-note-per-plan-line.md) | One progress note per plan line | Accepted |
| [0011](0011-deepseek-harness-through-the-standards.md) | DeepSeek Harness supported through the standards | Accepted (amends 0003) |
| [0012](0012-gemini-cli-hook-adapter.md) | Gemini CLI gets a hook adapter | Accepted (amends 0003, 0002) |
| [0013](0013-copilot-cloud-agent-setup-steps.md) | Copilot cloud agent: activate the git hooks through setup steps | Accepted (amends 0003) |
| [0014](0014-specifications-drafted-as-sourced-proposals.md) | Specifications drafted as sourced proposals, framing left out | Accepted |
| [0015](0015-local-event-journal.md) | Local event journal for gate refusals and overrides | Accepted |
| [0016](0016-dependencies-are-human-decisions.md) | Dependencies are human decisions, enforced at install, at the tool call and at commit | Accepted |
| [0017](0017-mutation-testing-on-domain-code.md) | Mutation testing on domain code, with a human-owned floor | Accepted |
| [0018](0018-risk-tiered-human-review.md) | Risk-tiered human review: the human applies high-risk changes | Accepted |
| [0019](0019-sandbox-contract-checked-by-script.md) | The sandbox is a contract checked by script, the dev container one implementation | Accepted |
| [0020](0020-unattended-runs-judged-by-a-supervisor.md) | Unattended runs: a supervisor judges each session, still no Stop hook | Accepted (answers 0009's revisit) |
| [0021](0021-changing-a-delivered-requirement.md) | A plan line names the delivered requirements it changes | Accepted |
