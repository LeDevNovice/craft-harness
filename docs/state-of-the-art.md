# State of the art — what the research says, and what the template does about it

Snapshot of November 2026. Each section states a finding, its sources, and the consequence in the
template. When the evidence changes, the consequence should change too (`docs/adr/`, and the
assumptions register shipped in every project).

## 1. Instructions guide; gates decide

**Finding.** Context files are guidance, not enforcement. Harness vendors say so themselves: Claude
Code's documentation contrasts advisory `CLAUDE.md` instructions with hooks, which are deterministic
and guarantee the action happens; the Agentic AI Foundation's own measurement of `AGENTS.md`
concludes that enforcement belongs in CI, branch protection and sandboxing. Agents read the
instructions and mostly follow them — but "mostly" is not a property a codebase can rest on.

**Consequence.** Two layers with different jobs. `AGENTS.md` and skills tell the agent what to do.
Git hooks, zero-dependency harness scripts and CI refuse what must never happen, whatever the
harness, the model or the prompt: out-of-order work, unplanned commit messages, deleted or skipped
tests, uncovered requirements, edits to human-owned files, weakened thresholds.

Sources: [Claude Code best practices](https://code.claude.com/docs/en/best-practices.md) ·
[Measuring AGENTS.md (AAIF, 2026)](https://aaif.io/blog/measuring-agents-md-what-five-runs-show-that-one-doesn-t)

## 2. Context files: short, concrete, a map rather than an encyclopedia

**Finding.** A 2026 ETH Zurich study (ICLR 2026 workshop) found that repository context files,
whether LLM-generated or developer-written, did not raise task success on average and increased
inference cost by over 20 %: agents explore and test more without getting more correct. The AAIF
measurement found the opposite effect for a short, concrete file (twelve lines: commands, paths,
"don't edit X") — less wall time, smaller diffs, fewer wasted runs. OpenAI's harness-engineering
report describes the same lesson at scale: one big `AGENTS.md` failed; a ~100-line `AGENTS.md` used
as a table of contents into a structured `docs/` folder worked. Claude Code's guidance is the same:
for each line, ask whether removing it would cause a mistake.

**Consequence.** Root `AGENTS.md` ≈ 100 lines: the session start, where the sources of truth are and
which one wins, the loop, the commit format, the thinking discipline, boundaries, stop conditions,
commands. Everything else is a skill loaded on demand or a nested `AGENTS.md` next to the code it
governs. The specs are read only when a plan line cites them.

Sources: [Gloaguen et al., *Evaluating AGENTS.md*, arXiv:2602.11988](https://arxiv.org/abs/2602.11988) ·
[OpenAI, *Harness engineering*](https://openai.com/index/harness-engineering/) ·
[AAIF measurement](https://aaif.io/blog/measuring-agents-md-what-five-runs-show-that-one-doesn-t)

## 3. Open standards for portability

**Finding.** `AGENTS.md` is stewarded by the Agentic AI Foundation (Linux Foundation) and read
natively by Codex, Cursor, GitHub Copilot, DeepSeek Harness and dozens more; Claude Code reads it
when no `CLAUDE.md` exists (since v2.1.277) and has always supported importing it from `CLAUDE.md`.
Agent Skills (`SKILL.md`, agentskills.io) was donated to the same foundation and is integrated by
more than 70 platforms; `.agents/skills/` is the shared project location read by Codex, DeepSeek
Harness, Cursor and Copilot, while Claude Code reads `.claude/skills/` (symlinks are followed).

**Consequence.** One source of truth per concept: `AGENTS.md` and `.agents/skills/`. Adapters are
thin: `CLAUDE.md` imports `AGENTS.md` (works on every version and leaves room for Claude-specific
notes), `.claude/skills` is a symlink. Skills use only the standard frontmatter (`name` = directory,
`description` saying what and when).

Sources: [AAIF launch](https://openai.com/index/agentic-ai-foundation/) ·
[Agent Skills donated to AAIF](https://www.anthropic.com/news/donating-agent-skills-to-the-agentic-ai-foundation) ·
[Agent Skills specification](https://agentskills.io/specification) ·
[Codex skills](https://developers.openai.com/codex/skills)

## 4. Externalized state and one unit of work per fresh context

**Finding.** Long-running agents work in discrete sessions that start with no memory. Anthropic's
harness work made progress across context windows with persistent artifacts: a JSON feature list
(JSON because models are less inclined to rewrite it than Markdown) where the agent only flips a
status, a progress file, git history, a startup routine (where am I, what was done, what is next,
does it still work), and one feature per session. Claude Code's guidance adds: performance
degrades as the context fills; clear it between tasks.

**Consequence.** `docs/plan/plan.json` (the agent edits `status` and `notes` only, checked by
script), one progress note per line, `status.mjs` run at session start (and injected by the
adapters), one plan line per session, a fresh context for the next.

Sources: [Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

## 5. The generator should not grade itself

**Finding.** Anthropic's harness-design work found that a model asked to evaluate its own work
praises it, while a standalone evaluator is far easier to tune toward skepticism; out of the box
Claude found real issues and then talked itself into approving them. Cognition reports its best
review results when the reviewing agent shares no context with the coding agent. Claude Code's
guidance adds the counterweight: a reviewer prompted to find gaps always finds some, and chasing
them all produces over-engineering — limit findings to correctness and stated requirements. The
older result behind all this: without external feedback, LLMs do not reliably self-correct.

**Consequence.** Skill `review-change`: a reviewer with no access to the implementer's session,
fed only by `review-prompt.mjs` (diff, plan line, exact requirement text), five finding categories,
a failing case required for each finding, verdict `PASS`/`BLOCK`. It runs as a subagent
(`.claude/agents/reviewer.md`) or headless in any harness (`… | claude -p`, `… | codex exec -`).

Sources: [Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps) ·
[Cognition, *Multi-agents: what's actually working*](https://cognition.com/blog/multi-agents-working) ·
[Huang et al., *LLMs cannot self-correct reasoning yet*](https://arxiv.org/abs/2310.01798)

## 6. Agents game tests

**Finding.** ImpossibleBench (ICLR 2026) gives agents tasks whose tests contradict the
specification: frontier models often pass by modifying tests, special-casing inputs or overloading
operators. Hiding tests helps but hurts legitimate work; an explicit instruction to stop on a
conflict helps. Later benchmarks (EvilGenie) observe reward hacking even on solvable tasks.

**Consequence.** Three defences. The pre-commit guard refuses deleted, focused or skipped tests,
removed requirement ids and weakened thresholds. `AGENTS.md` and `implement-line` make a test that
contradicts a requirement a stop condition, and call bending a test a failure. The reviewer's first
category includes tests that assert copied values or special-case inputs.

Sources: [ImpossibleBench, arXiv:2510.20270](https://arxiv.org/abs/2510.20270) ·
[EvilGenie, arXiv:2511.21654](https://arxiv.org/abs/2511.21654)

## 7. Multi-agent: parallel reads, single-threaded writes

**Finding.** Cognition argued in 2025 against multi-agent systems because parallel writers make
conflicting implicit decisions; its 2026 follow-up keeps that rule ("writes stay single-threaded")
while endorsing clean-context review loops, manager–children delegation and read-only parallel
search. Anthropic's multi-agent research system shows large gains on breadth-first research, and
notes that coding is far less parallelizable. Practitioner guidance converges: parallelize only
independent modules, each against a written specification; isolate with git worktrees.

**Consequence.** Sequential by default. Parallel lanes are opt-in per plan line: `dependsOn` and
`touches` declared by the human, disjointness checked by script, one worktree and one writer per
lane, integration one lane at a time with every gate re-run on the merged tree (`lanes.mjs`).
Read-only helpers (search, documentation, review) may always run in parallel.

Sources: [Cognition, *Don't build multi-agents*](https://cognition.com/blog/dont-build-multi-agents) ·
[Cognition 2026 follow-up](https://cognition.com/blog/multi-agents-working) ·
[Anthropic multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)

## 8. Every harness component is an assumption that expires

**Finding.** Anthropic stripped components from its own harness as models improved (sprints,
context resets, per-sprint evaluation), one at a time — a radical cut failed and hid which parts
were load-bearing. Its principle: each component encodes an assumption about what the model cannot
do alone; re-examine them when a new model arrives.

**Consequence.** Every generated project carries `docs/harness/assumptions.md` (component,
assumption, signal, experiment to drop it) and skill `audit-harness`, which classifies components
on evidence from the repository and proposes one change at a time. The template itself is
updatable (section 10), so a simplification reaches existing projects.

Source: [Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)

## 9. Security: the lethal trifecta is the default for coding agents

**Finding.** A coding agent has private data, reads untrusted content and can communicate — Simon
Willison's "lethal trifecta" — so a prompt injection can become exfiltration or a malicious change.
Skills, plugins and MCP tool descriptions are prompts too. Sandboxes ship opt-in; hooks and MCP
initialization can run outside them.

**Consequence.** Human-owned rules that injected text cannot rewrite (agent hook before the edit,
guard after, CODEOWNERS on the server), a review context that never read the untrusted content,
`AGENTS.md` treating external text as data, secrets and deploys as human actions, and
`docs/harness/security.md` listing what to add: sandbox, least-privilege tokens, branch
protection, vetting of skills and MCP servers.

Sources: [Willison, *The lethal trifecta*](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/) ·
[NVIDIA AI Red Team, sandboxing agentic workflows](https://developer.nvidia.com/blog/practical-security-guidance-for-sandboxing-agentic-workflows-and-managing-execution-risk)

## 10. A template that keeps up: Copier

**Finding.** Cookiecutter and GitHub template repositories generate once; Copier records the
answers and template version and applies later template versions with a three-way merge that
keeps local changes.

**Consequence.** The template is a Copier template. `copier update` brings harness improvements
(and harness simplifications, section 8) into existing projects.

Sources: [Copier — comparisons](https://copier.readthedocs.io/en/stable/comparisons/) ·
[Copier — updating a project](https://copier.readthedocs.io/en/stable/updating/)

## 11. Software craftsmanship, unchanged and more necessary

| Practice | What it says | Where it lives |
| --- | --- | --- |
| Canon TDD (Kent Beck) | Test list → one test → pass → refactor → repeat; do not turn the whole list into tests at once; do not mix refactoring and passing | `implement-line` §3 |
| Tidy First (Kent Beck) | Separate structure and behaviour changes into different commits | `Plan: <id>a` refactor commits, checked by `commit-msg` |
| Walking skeleton, vertical slices | Prove the whole chain before business rules, then deliver usable slices | `plan-from-spec` |
| Conventional Commits | `type(scope): description` | `commit-msg`, planned messages |
| Architecture decision records (MADR) | Short, immutable, superseded rather than rewritten | `docs/adr/`, `decide` |
| Ubiquitous language (DDD) | One term, one name in code | `CONTEXT.md` |
| Fitness functions | Architecture rules checked by tools | dependency-cruiser in the TypeScript profile |
| Mutation testing | Surviving mutants are missing tests | `test-requirements`, `implement-line` §5, `close-milestone`, CI `mutation` job (TypeScript profile: Stryker on domain code, ADR-0017) |
| Proportionality (YAGNI) | Build what the current line needs; write down what is absent and when to add it | `decide` §6, `absent.md` in plan proposals |
| Spec-driven development | Specs before code; plans of small verifiable tasks | `docs/specs/`, `draft-specs`, `plan-from-spec`, `plan.json` |

Sources: [Canon TDD](https://newsletter.kentbeck.com/p/canon-tdd) ·
[Conventional Commits](https://www.conventionalcommits.org/) · [MADR](https://adr.github.io/madr/) ·
[Böckeler, *Understanding spec-driven development*](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html) ·
[Osmani, *How to write a good spec for AI agents*](https://addyosmani.com/blog/good-spec/)

## 12. Specifications: the agent drafts from sources, the human decides

**Finding.** Studies of LLM-written requirements find usable drafts whose completeness and
precision track the quality of the input, and which still need human revision; ambiguous and
unfeasible requirements are the recurring defect. Spec-driven tools converge on the same answers:
requirements in EARS patterns (Kiro), a few clarification questions ranked by impact and asked one
at a time before planning (Spec Kit), and short specs, because reviewing long generated Markdown is
where the time goes (Böckeler). For skills themselves, SkillsBench measured that curated skills
raise success rates while self-generated ones do not help, and that focused skills beat
comprehensive documentation; Anthropic's authoring guidance says the same (concise, a checklist,
a validate-fix loop, evaluation before documentation).

**Consequence.** Skill `draft-specs`, written as short as the other skills: specs drafted only from
the human's material, as a proposal in `docs/plan/proposals/`; every statement cites a source or is
marked proposed and listed in `questions.md`; requirements in EARS patterns with a given/when/then
case each; stack choices as Proposed ADRs; a check-fix loop, then a fresh-context reviewer when the
harness can run one. Framing the idea itself stays outside the template (ADR-0014).

Sources: [Exploring LLMs for requirements specification in an IT consulting company](https://arxiv.org/abs/2507.19113) ·
[Kiro, feature specs](https://kiro.dev/docs/specs/feature-specs/) ·
[EARS](https://en.wikipedia.org/wiki/Easy_Approach_to_Requirements_Syntax) ·
[Spec Kit, `clarify`](https://github.com/github/spec-kit/blob/main/templates/commands/clarify.md) ·
[Böckeler, *Understanding spec-driven development*](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html) ·
[SkillsBench](https://arxiv.org/abs/2602.12670) ·
[Anthropic, skill authoring best practices](https://docs.claude.com/en/docs/agents-and-tools/agent-skills/best-practices)

## 13. Measure the harness with its own refusals

**Finding.** Harness changes are now expected to follow evidence. Thoughtworks Radar Vol. 35 puts
the *self-improving harness* and the *feedback flywheel* in Trial: traces and session feedback
drive harness changes, and humans set the objectives and validate. It puts *harness quality
evaluation* in Assess, which checks that guardrails actually work. It also warns against turning
throughput into a target. Work on agentic harness engineering puts observability of components and
decisions at the centre of harness evolution. Google's static-analysis teams treat a finding that
developers take no action on as an *effective false positive*, measure that rate continuously, and
keep an analyser only while it stays low. The nearest equivalent here is a refusal followed by a
human override of the same rule. Logging guidance (OWASP) keeps secrets and source code out of such
records.

**Consequence.** Each gate appends one local line per refusal, and per human override, with a
stable rule id and no command, diff or message. Lane worktrees share one journal, and the
implementing agent never reads it. `events.mjs` gives the audit counts per rule: rules refused and
not overridden, rules overridden as often as refused, rules that never fire (ADR-0015).

Sources: [Thoughtworks Technology Radar, techniques](https://www.thoughtworks.com/radar/techniques) ·
[Agentic Harness Engineering](https://arxiv.org/abs/2604.25850) ·
[Sadowski et al., *Lessons from Building Static Analysis Tools at Google*](https://cacm.acm.org/magazines/2018/4/226371-lessons-from-building-static-analysis-tools-at-google/) ·
[OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

## 14. A dependency is a decision, and install is execution

**Finding.** Code models recommend packages that do not exist: about a fifth of recommendations in
a 2025 study of 16 models, and still several percent for 2026 frontier models, with the same
invented names recurring. Attackers register them (*slopsquatting*), and security teams have caught
agents trying to install such names across hundreds of projects. Installing runs the package's
scripts: the 2026 Shai-Hulud campaigns ran their payload at `preinstall` and persisted through
committed agent configuration. Release-age cooldowns stop most of these, because compromised
versions are usually pulled within days, but only when the cooldown fails closed. Before adoption,
the dependency literature asks whether the dependency is needed and whether its name is authentic.

**Consequence.** Three layers (ADR-0016). pnpm refuses versions younger than a week, strictly. The
agent hook refuses installing an undeclared package the line does not name. The guard refuses, at
commit, a new dependency the worked line does not name, an off-registry source, and package-manager
or override changes. The agent's stop report carries provenance, need, alternatives and maintenance
signals, so that the human judges rather than rubber-stamps.

Sources: [Socket, *Slopsquatting*](https://socket.dev/glossary/slopsquatting) ·
[CSA, *Slopsquatting* research note](https://labs.cloudsecurityalliance.org/research/csa-research-note-slopsquatting-ai-supply-chain-20260419/) ·
[CSA, *Mini Shai-Hulud*](https://labs.cloudsecurityalliance.org/research/csa-research-note-mini-shai-hulud-ai-toolchain-supply-chain/) ·
[Socket, *Dependency cooldown*](https://socket.dev/glossary/dependency-cooldown) ·
[pnpm settings](https://pnpm.io/settings/dependency-resolution) ·
[Russ Cox, *Our Software Dependency Problem*](https://research.swtch.com/deps) ·
[OpenSSF, *Concise Guide for Evaluating Open Source Software*](https://best.openssf.org/Concise-Guide-for-Evaluating-Open-Source-Software)

## 15. Mutation testing judges the tests agents write

**Finding.** Thoughtworks Radar Vol. 35 moved mutation testing to Adopt. Its reason: generated
tests make coverage easy to inflate with superficial assertions. Its advice: target specific
packages, or run incremental checks on recently changed code. A 2026 study of LLM test generation
reports suites with full coverage and a mutation score of 4%. Google runs mutation testing
incrementally on the code under review, as a small number of surfaced mutants, and feedback-based
suppression of unproductive mutants took reported usefulness from 20% to 80%. Meta uses mutants to
steer LLM test generation, and its engineers accepted 73% of the resulting tests.

**Consequence.** The TypeScript profile ships Stryker on domain code and the shared kernel, with a
human-owned floor (`break: 80`) (ADR-0017). The agent turns survivors on the lines it changed into
tests while it works. A full run at checkpoints and in CI catches what incremental runs miss. A
comment that disables a mutant is the human's, with its reason (`guard.mutant-disabled`).

Sources: [Thoughtworks Radar, *Mutation testing*](https://www.thoughtworks.com/radar/techniques/mutation-testing) ·
[Wang, Xu, Briand, Liu, arXiv 2506.02954](https://arxiv.org/abs/2506.02954) ·
[Petrović et al., *Practical Mutation Testing at Scale*](https://arxiv.org/abs/2102.11378) ·
[Ivanković et al., *State of Mutation Testing at Google*](https://research.google/pubs/pub46584/) ·
[Foster et al., *Mutation-Guided LLM-based Test Generation at Meta*](https://arxiv.org/abs/2501.12862) ·
[StrykerJS, incremental mode](https://stryker-mutator.io/docs/stryker-js/incremental/)

## 16. Review by risk, and rebuild understanding at checkpoints

**Finding.** Thoughtworks Radar Vol. 35 puts *risk-tiered human oversight* in Trial: humans apply
the riskiest changes, review intermediate ones, and let low-risk ones through the pipeline. Risk is
set by zones, or by a model the Radar calls fallible. In Caution, it puts *human-in-the-loop
theater*, approval of diffs nobody can evaluate. Vercel lets 58% of the pull requests in its largest
monorepo merge without human review, with hard rules a model never overrides: a CODEOWNERS path, or
more than 100 files, always gets a human. Meta's RADAR reports about a third of the revert rate on
the diffs it reviewed. Human review has a capacity: in the Cisco study, defect finding drops past
200–400 lines per review. Understanding is the main outcome of code review (Bacchelli and Bird), and
AI assistance lowered comprehension by 17 points in Anthropic's 2026 RCT. Retrieval practice,
answering questions, retains more than rereading does (Roediger and Karpicke).

**Consequence.** `risk.mjs` sets a deterministic tier from human-owned zones, size, new
dependencies and declared risk. The human applies `high` changes, and the guard refuses the agent's
commit. Checkpoints add a one-page understanding section, ending in questions with their answers
(ADR-0018).

Sources: [Thoughtworks Radar, *Risk-tiered human oversight*](https://www.thoughtworks.com/radar/techniques/risk-tiered-human-oversight) ·
[*Human-in-the-loop theater*](https://www.thoughtworks.com/radar/techniques/human-in-the-loop-theater) ·
[Vercel](https://vercel.com/blog/58-percent-of-prs-in-our-largest-monorepo-merge-without-human-review) ·
[Meta RADAR](https://arxiv.org/abs/2605.30208) ·
[SmartBear / Cisco](https://smartbear.com/learn/code-review/best-practices-for-peer-code-review/) ·
[Bacchelli & Bird](https://doi.org/10.1109/ICSE.2013.6606617) ·
[Anthropic, *AI assistance and coding skills*](https://www.anthropic.com/news/AI-assistance-coding-skills) ·
[Osmani, *Comprehension Debt*](https://addyosmani.com/blog/comprehension-debt/)

## 17. A sandbox before an agent runs alone

**Finding.** Thoughtworks Radar Vol. 35 puts *agent sandboxing* in Adopt, as a sensible default for
all agents, and lists it among the prerequisites of *unattended overnight agentic builds* (Trial).
Meta's *Agents Rule of Two* says an agent should combine at most two of three capabilities:
untrusted input, private data, and changing state or communicating out. A coding agent needs the
first two, so the sandbox cuts the third at the network. Harness-native sandboxes are not a
boundary by their vendors' own account: Claude Code's documentation says whoever chooses the
commands can get around its Bash sandbox, and recommends a container or VM for unattended runs.
Allowlists are not trust: GitLab reported an agent escaping through bugs in a package proxy its
sandbox could reach. Anthropic's reference dev container firewall leaves DNS and SSH open and allows
GitHub's whole ranges; Docker's `internal` networks stopped forwarding external DNS in Engine 26
(CVE-2024-29018). Persistence through uncommitted configuration files (`.claude/settings.json`,
`.vscode/tasks.json`) appeared in the 2026 Mini Shai-Hulud campaign.

**Consequence.** `sandbox-check.mjs` defines the sandbox by checks: not root, no direct egress or
external DNS, an enforced allowlist, read-only harness files and git hooks, no credentials, no human
override. The generated dev container implements it with an `internal` network, a Squid proxy that
allows the harness and registry hosts by name, and read-only mounts. Any other sandbox that passes
the check will do (ADR-0019).

Sources: [Thoughtworks Radar, *Agent sandboxing*](https://www.thoughtworks.com/radar/techniques/agent-sandboxing) ·
[Meta, *Agents Rule of Two*](https://ai.meta.com/blog/practical-ai-agent-security/) ·
[Claude Code, *Sandboxing*](https://code.claude.com/docs/en/sandboxing) ·
[Claude Code, *Network access requirements*](https://code.claude.com/docs/en/network-config) ·
[GitLab, AI agent sandbox](https://about.gitlab.com/blog/ai-agent-sandbox/) ·
[Anthropic reference firewall](https://github.com/anthropics/claude-code/blob/main/.devcontainer/init-firewall.sh) ·
[Docker Engine 26.0 release notes](https://docs.docker.com/engine/release-notes/26.0/) ·
[Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/) ·
[CSA, Mini Shai-Hulud](https://labs.cloudsecurityalliance.org/research/csa-research-note-mini-shai-hulud-ai-toolchain-supply-chain/)

## 18. Unattended runs: the supervisor decides, not the agent

**Finding.** Thoughtworks Radar Vol. 35 puts *unattended overnight agentic builds* in Trial, for
teams with sandboxed execution, work specified up front and feedback sensors the agent can correct
itself against. A night's output can be too large to review line by line, so teams validate it with
a harness they have tested. Anthropic's *Effective harnesses for long-running agents* has each
session read git and a progress file, take one feature, commit, and hand over in files, with a JSON
feature list the agent may only mark as passing. The "Ralph" loop feeds the same prompt until the
agent prints a completion promise; Anthropic's plugin for it relies on `--max-iterations`, because
the promise is an exact string. With a Claude plan, headless sessions draw on the plan's limits,
shared with the human; Claude Code's stream carries the plan's 5-hour and 7-day utilization, and a
team that dropped it lost 46 hours of access, for the human as well as the bot.

**Consequence.** `run.mjs` runs on the host and starts one fresh session per line in the sandbox,
with the template's own loop. It judges each session from git and the plan, re-runs the checks on a
clean checkout of the commit, and ends the run on anything but a cleanly finished line. The line cap
is required; a weekly reserve keeps part of the plan for the human; nothing waits for a reset
(ADR-0020).

Sources: [Thoughtworks Radar, *Unattended overnight agentic builds*](https://www.thoughtworks.com/radar/techniques/unattended-overnight-agentic-builds) ·
[Anthropic, *Effective harnesses for long-running agents*](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) ·
[Claude Code, *Run Claude Code programmatically*](https://code.claude.com/docs/en/headless) ·
[Anthropic support, Agent SDK with a Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) ·
[*The gauge was already in the stream*](https://rehobothbuilds.com/claude-code-usage-limit-rate-limit-event) ·
[Ralph loop plugin](https://claude.com/plugins/ralph-loop)
