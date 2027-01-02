// Guards the plan (harness.config.json → plan).
//   node scripts/harness/plan-check.mjs            → validate the working-tree plan (verify, CI)
//   node scripts/harness/plan-check.mjs --staged   → also compare the staged plan with HEAD (pre-commit)
// Rules:
//   1. Structure: unique ids matching planIdPattern, known statuses, non-empty message/content/verification,
//      `risk` absent or "high", no range of requirement ids ("REQ-05 to REQ-10" hides four of them; only
//      a warning for a line that was already finished).
//   2. Dependencies: `dependsOn` names earlier lines only (no cycles). A line without `dependsOn` depends on
//      the previous line, so a plain plan is strictly sequential.
//   3. Order: a line may be in_progress, done or blocked only when all its dependencies are done.
//   4. Parallel work: several lines in progress at once need explicit, pairwise disjoint `touches`.
//   5. Against HEAD, only `status` and `notes` may change (structural edits: HARNESS_PLAN_EDIT=1, human only).
//   6. A line carrying `humanGate` becomes done only with HARNESS_HUMAN_GATE=<gate> (human only).
//   7. A line becomes `provided` (delivered outside the loop) only with HARNESS_PLAN_EDIT=1 (human only).
//   During a merge, rules 5–7 judge only the merge resolution, not the changes each parent already committed.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DONE,
  STARTED,
  STATUSES,
  config,
  dependencies,
  human,
  lines,
  mergeParents,
  readPlanAt,
  readPlanStaged,
  readPlanWorkingTree,
  recordOverride,
  refuse,
  repoRoot,
  requirementDefinitions,
  requirementIdsIn,
  requirementRanges,
  touchesOverlap,
} from "./lib.mjs";

const staged = process.argv.includes("--staged");
const plan = staged ? readPlanStaged() : readPlanWorkingTree();
const problems = [];
const all = lines(plan);
const idPattern = new RegExp(`^${config().planIdPattern}$`);
const position = new Map();

all.forEach((line, index) => {
  if (position.has(line.id)) problems.push(structure(`duplicate id ${line.id}`));
  position.set(line.id, index);
  if (!idPattern.test(line.id))
    problems.push(structure(`${line.id}: id does not match planIdPattern /${config().planIdPattern}/`));
  if (!STATUSES.includes(line.status))
    problems.push(structure(`${line.id}: unknown status "${line.status}"`));
  // Optional, human-owned like every field but status and notes: the human applies this line (ADR-0018).
  if ("risk" in line && line.risk !== "high")
    problems.push(structure(`${line.id}: "risk" can only be "high" (other tiers are computed)`));
  const changes = line.changes ?? [];
  if (!Array.isArray(changes) || changes.some((id) => requirementIdsIn(id)[0] !== id))
    problems.push(structure(`${line.id}: "changes" must be a list of requirement ids`));
  for (const field of ["message", "content", "verification"]) {
    if (typeof line[field] !== "string" || line[field].trim() === "")
      problems.push(structure(`${line.id}: missing "${field}"`));
  }
});

// A finished line cannot change any more; a commit that finishes one is judged as unfinished work.
const warnings = [];
const plansBefore = staged ? ["HEAD", ...mergeParents()].map(readPlanAt).filter(Boolean) : [];
const finishedBefore = plansBefore.length
  ? new Set(plansBefore.flatMap((p) => lines(p).filter((l) => DONE.has(l.status))).map((l) => l.id))
  : new Set(all.filter((l) => DONE.has(l.status)).map((l) => l.id));
for (const line of all) {
  for (const range of requirementRanges([line.message, line.content, line.verification].join("\n"))) {
    const message = `${line.id}: "${range.text}" hides the requirements in between from the tests and the review: ${insteadOf(range)}`;
    if (finishedBefore.has(line.id)) warnings.push(message);
    else problems.push({ rule: "plan.requirement-range", message });
  }
}

const status = new Map(all.map((l) => [l.id, l.status]));
const deps = dependencies(all);
for (const line of all) {
  for (const dep of line.dependsOn ?? []) {
    if (!position.has(dep)) problems.push(dependency(`${line.id}: dependsOn unknown line ${dep}`));
    else if (position.get(dep) >= position.get(line.id))
      problems.push(dependency(`${line.id}: dependsOn ${dep}, which is not earlier in the plan`));
  }
  if (STARTED.has(line.status)) {
    const open = (deps.get(line.id) ?? []).filter((d) => !DONE.has(status.get(d)));
    if (open.length)
      problems.push(
        dependency(
          `${line.id} is "${line.status}" but depends on unfinished ${open.join(", ")}: lines follow their dependencies`,
        ),
      );
  }
}

const inProgress = all.filter((l) => l.status === "in_progress");
for (let i = 0; i < inProgress.length; i++) {
  for (let j = i + 1; j < inProgress.length; j++) {
    if (touchesOverlap(inProgress[i], inProgress[j])) {
      problems.push({
        rule: "plan.parallel-overlap",
        message: `${inProgress[i].id} and ${inProgress[j].id} are both in progress without disjoint "touches"`,
      });
    }
  }
}

// Problems a human variable lifts (rules 5–7) are kept apart: they become an override record.
const suppressed = [];
if (staged) {
  // During a merge, only the resolution is judged: a change counts when it appears against HEAD and
  // against every merged parent (each parent's commits already passed this check).
  const [first, ...others] = ["HEAD", ...mergeParents()].map((ref) => changesSinceHead(readPlanAt(ref)));
  for (const problem of first) {
    if (!others.every((found) => found.some((p) => p.message === problem.message))) continue;
    (problem.liftedBy() ? suppressed : problems).push(problem);
  }
}

for (const warning of warnings) console.warn(`⚠ ${warning}`);
if (problems.length) refuse("plan-check", "plan check failed", problems);
recordOverride("plan-check", suppressed);
console.log(`✔ plan ok — ${all.filter((l) => DONE.has(l.status)).length}/${all.length} lines done`);

/** The ids the requirements file defines from one end of a range to the other. */
function insteadOf({ from, to }) {
  const path = join(repoRoot(), config().requirements.file);
  const [, prefix, first] = /^(.*?)(\d+)$/.exec(from) ?? [];
  const last = Number(/\d+$/.exec(to)?.[0]);
  const between = [...requirementDefinitions(existsSync(path) ? readFileSync(path, "utf8") : "").keys()]
    .map((id) => ({ id, number: id.startsWith(prefix) ? Number(id.slice(prefix?.length)) : NaN }))
    .filter(({ number }) => number >= Number(first) && number <= last)
    .sort((a, b) => a.number - b.number)
    .map(({ id }) => id);
  return between.length ? `write ${between.join(", ")} instead` : "name each requirement instead";
}

function structure(message) {
  return { rule: "plan.structure", message };
}

function dependency(message) {
  return { rule: "plan.dependency", message };
}

/** Rules 5, 6 and 7: what the staged plan may change compared with HEAD, or with a merged parent (nothing to compare on the first commit). */
function changesSinceHead(head) {
  if (!head) return [];
  const found = [];
  const before = new Map(lines(head).map((l) => [l.id, l]));
  if (JSON.stringify(strip(head)) !== JSON.stringify(strip(plan))) {
    found.push({
      rule: "plan.structural-edit",
      message:
        "plan structure changed: only `status` and `notes` may change (structural edits are human-only: HARNESS_PLAN_EDIT=1)",
      liftedBy: human.planEdit,
    });
  }
  for (const line of all) {
    const previous = before.get(line.id);
    if (line.status === "provided" && previous && previous.status !== "provided") {
      found.push({
        rule: "plan.provided",
        message: `${line.id} marked "provided": only the human declares work delivered outside the loop (HARNESS_PLAN_EDIT=1)`,
        liftedBy: human.planEdit,
      });
    }
    if (line.humanGate && line.status === "done" && previous?.status !== "done") {
      found.push({
        rule: "plan.human-gate",
        message: `${line.id} closes human checkpoint ${line.humanGate}: only the human marks it done (HARNESS_HUMAN_GATE=${line.humanGate})`,
        liftedBy: () => human.gate() === line.humanGate,
      });
    }
  }
  return found;
}

function strip(p) {
  const { milestones, ...rest } = p;
  return {
    ...rest,
    milestones: milestones.map((m) => ({
      ...m,
      lines: (m.lines ?? []).map(({ status: _s, notes: _n, ...kept }) => kept),
    })),
  };
}
