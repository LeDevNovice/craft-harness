// Traceability: every requirement id cited by a finished plan line is named by at least one test,
// and exists in the requirements file. A test written for an older text of the requirement may prove the
// old rule: that is a warning, and a refusal when the line that changes the requirement is being finished.
//   node scripts/harness/requirements-check.mjs
// With tests.titlePattern set (a regex whose group 2 is the test title), the id must appear in a test
// title; otherwise anywhere in a test file (docstring, marker, comment) — for languages whose test
// names cannot hold an id.
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  DONE,
  changedRequirements,
  config,
  git,
  isTestFile,
  lineText,
  lines,
  matchesAny,
  readPlanAt,
  readPlanWorkingTree,
  refuse,
  repoRoot,
  requirementDefinitions,
  requirementIdsIn,
  walk,
} from "./lib.mjs";

const root = repoRoot();
const { requirements, tests } = config();
const required = new Map(); // requirement id → plan ids citing it
const all = lines(readPlanWorkingTree());
for (const line of all) {
  if (!DONE.has(line.status) || line.status === "provided") continue;
  for (const id of requirementIdsIn(lineText(line))) required.set(id, [...(required.get(id) ?? []), line.id]);
}

const problems = [];
const requirementsPath = join(root, requirements.file);
const requirementsText = existsSync(requirementsPath) ? readFileSync(requirementsPath, "utf8") : "";
const known = new Set(requirementIdsIn(requirementsText));
for (const [id, by] of required) {
  if (!known.has(id))
    problems.push({
      rule: "requirements.undefined-id",
      message: `${id} (cited by ${by.join(", ")}) is not defined in ${requirements.file}`,
    });
}

const title = tests.titlePattern ? new RegExp(tests.titlePattern, "g") : null;
const tested = new Map(); // requirement id → test files naming it
// Human-owned files (the harness's own tests among them) never count as coverage of a requirement.
const files = tests.dirs.flatMap((dir) =>
  walk(join(root, dir), (p) => {
    const rel = relative(root, p).split("\\").join("/");
    return isTestFile(rel) && !matchesAny(rel, config().ownedPaths);
  }),
);
for (const file of new Set(files)) {
  const source = readFileSync(file, "utf8");
  const named = title ? [...source.matchAll(title)].map((match) => match[2]).join("\n") : source;
  const path = relative(root, file).split("\\").join("/");
  for (const id of requirementIdsIn(named)) tested.set(id, [...(tested.get(id) ?? []), path]);
}
for (const [id, by] of required) {
  if (!tested.has(id))
    problems.push({
      rule: "requirements.untested-id",
      message: `${id} (cited by ${by.join(", ")}) has no test ${title ? "title" : "file"} naming it`,
    });
}

const finishedBefore = new Set(
  lines(readPlanAt("HEAD") ?? { milestones: [] })
    .filter((l) => DONE.has(l.status))
    .map((l) => l.id),
);
const changing = (id, wanted) => all.find((l) => changedRequirements(l).includes(id) && wanted(l))?.id;
for (const id of changedSinceTested()) {
  const what = `${id} changed after the tests that name it (${tested.get(id).join(", ")})`;
  const finishing = changing(id, (l) => l.status === "done" && !finishedBefore.has(l.id));
  const planned = changing(id, (l) => !DONE.has(l.status));
  if (finishing)
    problems.push({
      rule: "requirements.stale-tests",
      message: `${what}, and ${finishing} changes it: rewrite them for the new rule, keeping the id`,
    });
  else if (planned) console.warn(`⚠ ${what}: ${planned} rewrites them`);
  else
    console.warn(
      `⚠ ${what}: they may still prove the old rule. The human plans a line with "changes": ["${id}"], or, if the rule is the same in other words, commits with the trailer "Same-rule: ${id}"`,
    );
}

if (problems.length) refuse("requirements-check", "requirements check failed", problems);
console.log(`✔ requirements: ${required.size} cited requirement(s) defined and covered by named tests`);

/**
 * The requirements of finished lines whose text is no longer the one their tests were last changed for.
 * Formatting does not count, nor a text the human declared equivalent. Only a hint: any change to one of the
 * files counts as a change to the tests, and a shallow clone (CI) has no history to compare with.
 */
function changedSinceTested() {
  const candidates = [...required.keys()].filter((id) => tested.has(id));
  const run = (...args) => git(["-c", "core.quotePath=false", ...args], { allowFail: true, cwd: root }) ?? "";
  if (!candidates.length || !run("rev-parse", "--verify", "--quiet", "HEAD")) return [];

  const beingChanged = new Set(
    `${run("diff", "--name-only", "HEAD")}\n${run("ls-files", "--others", "--exclude-standard")}`.split("\n"),
  );
  const order = []; // commits that touched a test file, newest first
  const lastCommit = new Map(); // test file → index in `order`
  for (const row of run("log", "--format=commit %H", "--name-only", "--", ...tests.dirs).split("\n")) {
    if (/^commit [0-9a-f]{40,}$/.test(row)) order.push(row.slice(7));
    else if (row && !lastCommit.has(row)) lastCommit.set(row, order.length - 1);
  }

  const plain = (text) => text?.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  const versions = new Map();
  const textAt = (commit, id) => {
    if (!versions.has(commit))
      versions.set(commit, requirementDefinitions(run("show", `${commit}:${requirements.file}`)));
    return plain(versions.get(commit).get(id));
  };
  const now = requirementDefinitions(requirementsText);
  const sameRule = run(
    "log",
    "--format=%H %(trailers:key=Same-rule,valueonly,separator=%x20)",
    "--grep=^Same-rule:",
  )
    .split("\n")
    .map((row) => ({ commit: row.split(" ")[0], ids: requirementIdsIn(row) }));

  return candidates.filter((id) => {
    const files = tested.get(id);
    const text = plain(now.get(id));
    if (!text || files.some((file) => beingChanged.has(file) || !lastCommit.has(file))) return false;
    const before = textAt(order[Math.min(...files.map((file) => lastCommit.get(file)))], id);
    if (!before || before === text) return false;
    return !sameRule.some(({ commit, ids }) => ids.includes(id) && textAt(commit, id) === text);
  });
}
