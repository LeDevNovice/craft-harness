---
name: close-milestone
description: Prepare the evidence pack for a human checkpoint at the end of a milestone — run every gate, write docs/plan/checkpoints/<gate>.md with what was delivered, evidence, decisions, open risks, a review map by risk tier and a one-page section that helps the human understand the milestone, include a fresh-context review of the whole milestone, list what the human must decide, then stop. Use when the last line of a milestone is done or the next plan line carries the milestone's humanGate, not for a trial in the middle of it.
---

# Close a milestone

1. Run everything: `node scripts/harness/verify.mjs`, the slower suites the project defines
   (integration, end-to-end, build budgets), and the `mutate` command with `--force` when domain
   code changed: a full run, since incremental mode keeps results that are no longer true. Run it
   alone: on a busy machine, more mutants time out, and a timeout counts as a kill.
2. Write `docs/plan/checkpoints/<gate>.md`:
   - what the milestone delivered (plan ids and one line each);
   - evidence: command outputs, screenshot paths, measurements against budgets, the mutation score
     per file, the survivors left and the timeouts, with their reasons;
   - the CI result of the commit under review, with its link:
     `gh run list --commit $(git rev-parse HEAD)`. If there is none (not pushed, never ran, no `gh`),
     write "no CI evidence" and why. A local run does not replace it;
   - for a product people use, the **trial notes**: who tried it, what they did without help, where they
     got stuck, and what changed since (`docs/plan/checkpoints/*-trial.md`). If nobody did, write "no
     trial" and put one in step 4. Green tests prove the spec, not that people understand the product;
   - decisions taken during the milestone (`git log --grep "Decision:" <start>..HEAD`);
   - open risks and follow-ups collected from `docs/plan/progress/*.md`;
   - **Understand this milestone**: one page at most (see below).
3. Have a fresh-context reviewer run skill `review-change` on the whole milestone
   (`node scripts/harness/review-prompt.mjs --line <gate line> --range <start>..HEAD`), findings in
   categories 1–4 only; include its verdict unedited.
4. List what the human must do or decide: a green CI run if the pack has none, a trial by someone who
   has not seen the product, accounts, secrets, deploys, product choices, ADRs to write, plan lines to
   add or change.
5. Commit `docs: prepare checkpoint <gate>` with trailer `Plan: <gate line id>` and stop. Only the
   human marks the gate line done.

## Understand this milestone

The evidence pack proves the milestone is done. This section helps the human know how the code now
works: knowing is the point of review, and delegated code erodes it. Keep it to one page.

1. **Tour by concept, not by commit.** For each new domain concept or flow: one sentence, its
   `CONTEXT.md` term, where it lives (`file:line`), the requirement it serves, the test that proves it.
2. **Review map.** `node scripts/harness/risk.mjs --range <start>..HEAD --per-commit`, grouped by
   tier:
   - `high`: applied by the human;
   - `normal`: size and review verdict; the human reads these now;
   - `low`: pick one at random for the human to check by eye, which audits the classification.
3. **Decisions.** Each `Decision:` line with the option it rejected.
4. **Questions to answer before reading on.** Three to five, about behaviour, failure modes and
   "where would you change X". Put the answers below a `---` separator, each with the `file:line`
   that answers it. A human who cannot answer one reads that code before closing the gate.

Nothing checks the answers: understanding is not machine-checkable. Say so in the section. "I could
not answer Q3" is a valid reason to keep the gate open.
