// pre-commit guard on the staged diff. Refuses, whatever the harness that produced the change:
//   - edits to human-owned files (specs, requirements, ADRs, agent instructions, the harness itself);
//   - deleted, focused or skipped tests, and tests that stop naming a requirement id;
//   - weakened quality thresholds (type strictness, lint severity, coverage, budgets…);
//   - comments that disable a mutant (tests.suppressPatterns), in any file the agent may edit;
//   - high-risk changes (review zones, size, new dependency, declared risk): the human applies them;
//   - dependencies the plan line does not name, prereleases, sources outside the registry, and changes
//     to the package manager or to overrides (docs/harness/security.md).
// Human overrides: HARNESS_HUMAN=1 (owned files, dependencies), HARNESS_ALLOW_TEST_CHANGE=1 (tests,
// thresholds and mutant suppressions).
// During a merge, only the merge resolution is judged (see below).
// Test and threshold rules apply to files the agent may edit; owned files fall under the first rule.
import {
  config,
  declaredDependencies,
  git,
  human,
  isTestFile,
  leavesRegistry,
  lineText,
  manifestDependencies,
  matchesAny,
  mergeParents,
  namesPackage,
  prereleaseIn,
  readManifest,
  recordOverride,
  refuse,
  requirementIdsIn,
  riskReasons,
  stagedWorkedLines,
} from "./lib.mjs";

if (git(["rev-parse", "--git-dir"], { allowFail: true }) === null) {
  console.log("· guard: not a git repository yet, nothing staged to check");
  process.exit(0);
}

const { ownedPaths, tests, thresholds, dependencies } = config();
const skipPatterns = tests.skipPatterns.map((p) => new RegExp(p));
// Comments that hide a surviving mutant, as `.skip` hides a failing test (`// Stryker disable …`).
const suppressPatterns = tests.suppressPatterns.map((p) => new RegExp(p));
const thresholdKeywords = thresholds.keywords.length ? new RegExp(thresholds.keywords.join("|"), "i") : null;

// The plan lines this commit works on: in progress in the staged plan, or completed by this commit.
// Only their human-owned fields count (lineText): `notes` is the agent's.
const worked = stagedWorkedLines();
const workedText = worked.map(lineText).join("\n");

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
    if (kind !== "D" && matchesAny(path, dependencies.manifests))
      for (const [key, problem] of manifestProblems(path, base ?? "HEAD")) owned.set(key, problem);
    if (kind === "D" && isTestFile(path) && !matchesAny(path, ownedPaths))
      tests.set(`deleted ${path}`, {
        rule: "guard.test-file-deleted",
        path,
        message: `${path}: deleting a test file`,
      });
  }

  // A high-risk change is applied by the human (ADR-0018). On a merge, only zone files the
  // resolution changed count: size, dependencies and declared risk were judged on each side's commits.
  const hasHead = git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true }) !== null;
  if (hasHead)
    for (const reason of riskReasons({ from: base ?? "HEAD", to: ":", worked }).reasons)
      if (reason.tier === "high" && (!base || reason.kind === "zone"))
        owned.set(`risk ${reason.key}`, {
          rule: "guard.high-risk",
          path: reason.path,
          message: `high-risk change, ${reason.text}: stage it, write the progress note and stop; the human reviews and commits it (HARNESS_HUMAN=1)`,
        });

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
    if (added && suppressPatterns.some((re) => re.test(text)))
      tests.set(`suppress ${current} ${text}`, {
        rule: "guard.mutant-disabled",
        path: current,
        message: `${current}: mutant suppression added → "${text.trim()}". A surviving mutant is a missing test; report an equivalent one to the human`,
      });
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

/**
 * Dependency changes a human decides (lifted by HARNESS_HUMAN=1): a name no manifest declared at
 * `base` and the worked line does not name; a specifier that leaves the registry; a prerelease; the
 * package manager; overrides. Other version changes and removals pass: pnpm checks them at install.
 */
function manifestProblems(path, base) {
  const problems = new Map();
  const next = readManifest(path, ":");
  if (!next) return problems;
  const previous = readManifest(path, base) ?? {};
  const known = declaredDependencies(base);
  const before = manifestDependencies(previous);
  for (const [name, spec] of manifestDependencies(next)) {
    if (!known.has(name) && !namesPackage(workedText, name))
      problems.set(`dependency ${name}`, {
        rule: "guard.dependency-added",
        path,
        message: `${path}: new dependency "${name}" that the plan line does not name. Stop and report it (skill decide): a dependency is the human's decision`,
      });
    if (spec !== before.get(name) && leavesRegistry(name, spec))
      problems.set(`source ${path} ${name} ${spec}`, {
        rule: "guard.dependency-source",
        path,
        message: `${path}: "${name}": "${spec}" takes the package from outside the registry (git, URL, file, link, alias)`,
      });
    const prerelease = spec !== before.get(name) && prereleaseIn(name, spec);
    if (prerelease)
      problems.set(`prerelease ${path} ${name} ${spec}`, {
        rule: "guard.dependency-prerelease",
        path,
        message: `${path}: "${name}": ${prerelease} is a prerelease. pnpm picks one by itself when the stable release is younger than minimumReleaseAge: install an exact, older stable version, or report it. Only the human accepts a prerelease`,
      });
  }
  const changed = (read) => JSON.stringify(read(next) ?? null) !== JSON.stringify(read(previous) ?? null);
  if (changed((m) => m.packageManager) || changed((m) => m.devEngines?.packageManager))
    problems.set(`package-manager ${path}`, {
      rule: "guard.package-manager",
      path,
      message: `${path}: the package manager changed (packageManager): CI installs it, so only the human changes it`,
    });
  for (const field of ["pnpm", "overrides", "resolutions"])
    if (changed((m) => m[field]))
      problems.set(`override ${path} ${field}`, {
        rule: "guard.dependency-override",
        path,
        message: `${path}: "${field}" changed: overrides and package-manager settings are the human's`,
      });
  return problems;
}
