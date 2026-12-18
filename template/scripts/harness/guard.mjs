// pre-commit guard on the staged diff. Refuses, whatever the harness that produced the change:
//   - edits to human-owned files (specs, requirements, ADRs, agent instructions, the harness itself);
//   - deleted, focused or skipped tests, and tests that stop naming a requirement id;
//   - weakened quality thresholds (type strictness, lint severity, coverage, budgets…).
// Human overrides: HARNESS_HUMAN=1 (owned files), HARNESS_ALLOW_TEST_CHANGE=1 (tests and thresholds).
// During a merge, only the merge resolution is judged (see below).
// Test and threshold rules apply to files the agent may edit; owned files fall under the first rule.
import {
  config,
  git,
  human,
  isTestFile,
  matchesAny,
  mergeParents,
  recordOverride,
  refuse,
  requirementIdsIn,
} from "./lib.mjs";

if (git(["rev-parse", "--git-dir"], { allowFail: true }) === null) {
  console.log("· guard: not a git repository yet, nothing staged to check");
  process.exit(0);
}

const { ownedPaths, tests, thresholds } = config();
const skipPatterns = tests.skipPatterns.map((p) => new RegExp(p));
const thresholdKeywords = thresholds.keywords.length ? new RegExp(thresholds.keywords.join("|"), "i") : null;

// Outside a merge the staged diff is judged against HEAD. During a merge only the resolution is
// judged: a problem counts when it appears against HEAD and against every merged parent (each parent's
// commits already passed this guard, with any human override they carried).
const bases = ["HEAD", ...mergeParents()];
const found = bases.map((base) => problemsAgainst(bases.length > 1 ? base : null));
const common = (kind) =>
  [...found[0][kind]].filter(([key]) => found.every((f) => f[kind].has(key))).map(([, problem]) => problem);
const ownedProblems = common("owned");
const testProblems = common("tests");

/** Problems of the staged change compared with `base` (null: plain `git diff --cached`), keyed so they can be compared across bases. */
function problemsAgainst(base) {
  const owned = new Map();
  const tests = new Map();
  // Unquoted paths: git would otherwise quote non-ASCII paths, which then match no glob.
  const diffArgs = ["-c", "core.quotePath=false", "diff", "--cached", "--no-renames"];
  if (base) diffArgs.push(base);
  const status = git([...diffArgs, "--name-status"]);
  for (const row of status ? status.split("\n") : []) {
    const [kind, path] = row.split("\t");
    if (matchesAny(path, ownedPaths))
      owned.set(path, {
        rule: "guard.owned-file",
        path,
        message: `${path}: human-owned file (${kind}). Report the needed change instead of making it.`,
      });
    if (kind === "D" && isTestFile(path) && !matchesAny(path, ownedPaths))
      tests.set(`deleted ${path}`, {
        rule: "guard.test-file-deleted",
        path,
        message: `${path}: deleting a test file`,
      });
  }

  const diff = git([...diffArgs, "--unified=0", "--no-color", "--no-ext-diff"]) ?? "";
  let current = "";
  const removedIds = new Map();
  const addedIds = new Map();
  for (const row of diff.split("\n")) {
    // Headers end with a TAB when the path contains a space.
    if (row.startsWith("+++ "))
      current = row.startsWith("+++ b/") ? row.slice(6).replace(/\t$/, "") : current;
    if (row.startsWith("--- ") && row.slice(4).startsWith("a/")) current = row.slice(6).replace(/\t$/, "");
    if (row.startsWith("+++") || row.startsWith("---")) continue;
    const added = row.startsWith("+");
    const removed = row.startsWith("-");
    if (!added && !removed) continue;
    const text = row.slice(1);

    if (matchesAny(current, ownedPaths)) continue;
    if (isTestFile(current)) {
      if (added && skipPatterns.some((re) => re.test(text)))
        tests.set(`skip ${current} ${text}`, {
          rule: "guard.test-skipped",
          path: current,
          message: `${current}: focused or skipped test added → "${text.trim()}"`,
        });
      for (const id of requirementIdsIn(text)) {
        const bucket = removed ? removedIds : addedIds;
        bucket.set(id, (bucket.get(id) ?? 0) + 1);
      }
    }
    if (
      removed &&
      thresholdKeywords &&
      matchesAny(current, thresholds.files) &&
      thresholdKeywords.test(text)
    ) {
      tests.set(`threshold ${current} ${text}`, {
        rule: "guard.threshold-changed",
        path: current,
        message: `${current}: a quality threshold line changed ("${text.trim()}") — thresholds are human-owned`,
      });
    }
  }
  for (const [id, count] of removedIds) {
    if ((addedIds.get(id) ?? 0) < count)
      tests.set(`ids ${id}`, {
        rule: "guard.requirement-tests-removed",
        message: `tests naming ${id} were removed or renamed`,
      });
  }
  return { owned, tests };
}

const problems = [...(human.any() ? [] : ownedProblems), ...(human.testChange() ? [] : testProblems)];
if (problems.length) refuse("guard", "pre-commit guard refused the commit", problems);
recordOverride("guard", [...(human.any() ? ownedProblems : []), ...(human.testChange() ? testProblems : [])]);
console.log("✔ guard: no human-owned file, test or threshold weakened");
