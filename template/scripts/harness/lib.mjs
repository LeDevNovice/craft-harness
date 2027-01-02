// Shared helpers for the harness scripts. Node >= 22, no dependencies, any project language.
// Every rule a script enforces is configured in harness.config.json (human-owned).
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const STATUSES = ["todo", "in_progress", "done", "provided", "blocked"];
export const DONE = new Set(["done", "provided"]);
export const STARTED = new Set(["in_progress", "done", "blocked"]);

const DEFAULTS = {
  plan: "docs/plan/plan.json",
  progressDir: "docs/plan/progress",
  planIdPattern: "M\\d+\\.\\d+",
  commitTypes: ["feat", "fix", "refactor", "test", "docs", "chore", "build", "ci", "perf", "revert"],
  requirements: { file: "docs/requirements.md", idPattern: "REQ-\\d{2,}" },
  tests: {
    dirs: ["."],
    filePattern: "(\\.(test|spec)\\.[cm]?[jt]sx?$)|((^|/)test_[^/]*\\.py$)|(_test\\.(py|go)$)",
    titlePattern: null,
    skipPatterns: [],
    suppressPatterns: [],
  },
  ownedPaths: [],
  thresholds: { files: [], keywords: [] },
  commands: { check: null, precommit: null, mutate: null },
  forbiddenCommands: [],
  lanes: { root: "../{repo}-lanes", branchPrefix: "lane/" },
  events: { enabled: true },
  dependencies: { manifests: ["package.json", "**/package.json"] },
  review: { zones: [], lowPaths: [], maxChangedLines: 400, ignoreForSize: [] },
  sandbox: {
    readOnly: [
      "AGENTS.md",
      "CLAUDE.md",
      "harness.config.json",
      ".agents",
      ".claude",
      ".codex",
      ".gemini",
      ".githooks",
      ".vscode",
      ".devcontainer",
      "scripts/harness",
    ],
    allowlist: ".devcontainer/allowlist.txt",
    deniedHost: "example.com",
  },
  runner: {
    harness: null,
    command: null,
    parser: null,
    exec: ["devcontainer", "exec", "--workspace-folder", "."],
    maxLines: 3,
    sessionMinutes: 90,
    maxTurns: 300,
    weeklyReserve: 0.3,
    branchPrefix: "run/",
    prepare: null,
    mutatePaths: [],
  },
};

/** The skills link of the Claude Code adapter, to .agents/skills. */
export const CLAUDE_SKILLS = ".claude/skills";

/** The link belongs to the Claude Code adapter only (CLAUDE.md), not to Cursor. */
export function usesClaudeSkills(root) {
  return existsSync(join(root, "CLAUDE.md")) && existsSync(join(root, dirname(CLAUDE_SKILLS)));
}

/** Repository root (works inside linked worktrees too). */
export function repoRoot() {
  return git(["rev-parse", "--show-toplevel"], { allowFail: true }) ?? process.cwd();
}

let cached;
export function config() {
  if (cached) return cached;
  const path = join(repoRoot(), "harness.config.json");
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  cached = {
    ...DEFAULTS,
    ...raw,
    requirements: { ...DEFAULTS.requirements, ...raw.requirements },
    tests: { ...DEFAULTS.tests, ...raw.tests },
    thresholds: { ...DEFAULTS.thresholds, ...raw.thresholds },
    commands: { ...DEFAULTS.commands, ...raw.commands },
    lanes: { ...DEFAULTS.lanes, ...raw.lanes },
    events: { ...DEFAULTS.events, ...raw.events },
    dependencies: { ...DEFAULTS.dependencies, ...raw.dependencies },
    review: { ...DEFAULTS.review, ...raw.review },
    sandbox: { ...DEFAULTS.sandbox, ...raw.sandbox },
    runner: { ...DEFAULTS.runner, ...raw.runner },
  };
  return cached;
}

export function git(args, { allowFail = false, cwd } = {}) {
  try {
    const maxBuffer = 2 ** 26; // a long history or a milestone's diff does not fit in the default 1 MiB
    const stdio = ["ignore", "pipe", "pipe"];
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio, maxBuffer }).trim();
  } catch (error) {
    if (allowFail) return null;
    throw error;
  }
}

/**
 * Whether the current branch is the default one: the remote's when git knows it (a clone does), else
 * main or master. False on a detached HEAD, as in CI.
 */
export function onDefaultBranch() {
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true });
  if (!branch) return false;
  const remote = git(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], { allowFail: true });
  return remote ? remote === `origin/${branch}` : ["main", "master"].includes(branch);
}

/** Human-only overrides. Agents must never set these (blocked by the agent hook, stated in AGENTS.md). */
export const human = {
  any: () => process.env.HARNESS_HUMAN === "1",
  gate: () => process.env.HARNESS_HUMAN_GATE ?? null,
  planEdit: () => process.env.HARNESS_PLAN_EDIT === "1",
  testChange: () => process.env.HARNESS_ALLOW_TEST_CHANGE === "1",
};
export const HUMAN_VARIABLES = [
  "HARNESS_HUMAN",
  "HARNESS_HUMAN_GATE",
  "HARNESS_PLAN_EDIT",
  "HARNESS_ALLOW_TEST_CHANGE",
];

/**
 * Parents being merged in (MERGE_HEAD), or [] outside a merge. During a merge the gates judge only the
 * resolution: a problem counts when it appears against HEAD and against every merged parent, because
 * each parent's own commits already passed the gates (with any human override they carried).
 */
export function mergeParents() {
  const path = git(["rev-parse", "--git-path", "MERGE_HEAD"], { allowFail: true });
  const file = path && resolve(path); // git prints it relative to the current directory
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean);
}

// ---------- plan ----------

export function readPlanWorkingTree() {
  return JSON.parse(readFileSync(join(repoRoot(), config().plan), "utf8"));
}

/** Plan as committed in `ref` (default HEAD), or null when it does not exist there. */
export function readPlanAt(ref = "HEAD") {
  const raw = git(["show", `${ref}:${config().plan}`], { allowFail: true });
  return raw === null ? null : JSON.parse(raw);
}

/** Plan as staged in the index (what the commit will contain). */
export function readPlanStaged() {
  const raw = git(["show", `:${config().plan}`], { allowFail: true });
  return raw === null ? readPlanWorkingTree() : JSON.parse(raw);
}

/** Flat list of plan lines, in plan order, each with its milestone id. */
export function lines(plan) {
  return plan.milestones.flatMap((m) => (m.lines ?? []).map((l) => ({ ...l, milestone: m.id })));
}

/**
 * Dependencies of each line. Explicit `dependsOn` wins; otherwise a line depends on the previous
 * non-provided line, which makes a plain plan strictly sequential. "provided" lines (delivered by the
 * human with the harness) take no part in the ordering.
 */
export function dependencies(all) {
  const deps = new Map();
  let previous = null;
  for (const line of all) {
    if (line.status === "provided") continue;
    deps.set(line.id, line.dependsOn ?? (previous ? [previous] : []));
    previous = line.id;
  }
  return deps;
}

/** Lines whose status is todo and whose dependencies are all done. */
export function readyLines(all) {
  const status = new Map(all.map((l) => [l.id, l.status]));
  const deps = dependencies(all);
  return all.filter(
    (l) => l.status === "todo" && (deps.get(l.id) ?? []).every((d) => DONE.has(status.get(d))),
  );
}

export function requirementIdsIn(text) {
  const re = new RegExp(`\\b${config().requirements.idPattern}\\b`, "g");
  return [...new Set(String(text ?? "").match(re) ?? [])];
}

/**
 * Ranges of requirement ids in a text ("REQ-05 to REQ-10", "REQ-05..10"): [{ text, from, to }]. Only the
 * ids a text names count, so a range hides the ones in between. A bare number is read as the end of a
 * range only when nothing separates it ("REQ-05-10"), since "REQ-05 to 12 cards" is not one.
 */
export function requirementRanges(text) {
  const id = `(?:${config().requirements.idPattern})`;
  const mark = "[*_`]*";
  const range = new RegExp(
    `\\b(${id})(?:${mark}\\s*(?:to|through|à|[-–—…]|\\.{2,3})\\s*${mark}(${id})|(?:[-–—…]|\\.{2,3})(\\d+))\\b`,
    "gi",
  );
  return [...String(text ?? "").matchAll(range)].map(([found, from, to, number]) => ({
    text: found,
    from,
    to: to ?? from.replace(/\d+$/, number),
  }));
}

/**
 * The text of each requirement, by the id it defines: Map(id → text). An id is defined where it opens a
 * list item, a heading or a table row; elsewhere it is only mentioned. A list item keeps its wrapped and
 * indented lines, a heading its section, as Markdown reads them.
 */
export function requirementDefinitions(markdown) {
  const id = config().requirements.idPattern;
  const opening = new RegExp(`^( *)(?:([-*+]|\\d+[.)]) +|(#{1,6}) +|\\| *)[*_\`[]*(${id})\\b`);
  const rows = markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .map((row) => row.trimEnd());
  const indentOf = (row) => row.search(/\S/);
  const definitions = new Map();
  for (let i = 0; i < rows.length; i++) {
    const match = opening.exec(rows[i]);
    if (!match) continue;
    const [, { length: indent }, item, heading, name] = match;
    let end = i + 1;
    if (item) end = itemEnd(i, indent);
    else if (heading) while (end < rows.length && !closesSection(rows[end], heading.length)) end++;
    const text = rows.slice(i, end).join("\n").trimEnd();
    definitions.set(name, definitions.has(name) ? `${definitions.get(name)}\n${text}` : text);
    i = end - 1;
  }
  return definitions;

  function itemEnd(start, indent) {
    for (let j = start + 1; j < rows.length; j++) {
      const inside = indentOf(rows[j]) > indent;
      if (rows[j] === "" || inside) continue;
      const wraps = rows[j - 1] !== "" && !/^ *([-*+]|\d+[.)]|#{1,6}|\|)( |$)/.test(rows[j]);
      if (!wraps) return j;
    }
    return rows.length;
  }

  function closesSection(row, level) {
    const next = /^(#{1,6}) /.exec(row);
    return (next && next[1].length <= level) || opening.test(row);
  }
}

export function lineText(line) {
  return [
    line.message,
    line.content,
    line.verification,
    ...(line.requirements ?? []),
    ...changedRequirements(line),
  ].join(" ");
}

/** The delivered requirements this line changes: the tests of the old rule are to be rewritten (ADR-0021). */
export function changedRequirements(line) {
  return Array.isArray(line.changes) ? line.changes : [];
}

// ---------- dependencies (docs/harness/security.md) ----------

export const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

/** Manifest paths at a ref ("HEAD", a commit), in the index (":") or in the working tree (null). */
export function manifestPaths(ref) {
  const args =
    ref === null
      ? ["ls-files", "--cached", "--others", "--exclude-standard"] // untracked manifests count too
      : ref === ":"
        ? ["ls-files"]
        : ["ls-tree", "-r", "--name-only", ref];
  const listed = git(["-c", "core.quotePath=false", ...args], { allowFail: true });
  return (listed ? listed.split("\n") : []).filter((p) => matchesAny(p, config().dependencies.manifests));
}

/** A parsed package.json at a ref, in the index (":") or in the working tree (null); null when absent or not JSON. */
export function readManifest(path, ref) {
  try {
    const raw =
      ref === null
        ? readFileSync(join(repoRoot(), path), "utf8")
        : git(["show", `${ref === ":" ? "" : ref}:${path}`], { allowFail: true });
    const parsed = raw === null ? null : JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** name → specifier, across the dependency fields of one manifest. */
export function manifestDependencies(manifest) {
  const found = new Map();
  for (const field of DEPENDENCY_FIELDS)
    for (const [name, spec] of Object.entries(manifest?.[field] ?? {}))
      if (!found.has(name)) found.set(name, spec);
  return found;
}

/** Every dependency name declared by any manifest at a ref, in the index or in the working tree. */
export function declaredDependencies(ref) {
  const names = new Set();
  for (const path of manifestPaths(ref))
    for (const name of manifestDependencies(readManifest(path, ref)).keys()) names.add(name);
  return names;
}

/** Whether a text names a package as a whole word (`zod`, `@types/node`), not as part of another name. */
export function namesPackage(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(`(?<![\\w@/.-])${escaped}(?![\\w/-]|\\.\\w)`).test(String(text ?? ""));
}

/**
 * Whether a specifier takes the package from somewhere else than the registry under its own name:
 * git, GitHub shorthand, URL, file, link, JSR, or an npm: alias to another name.
 */
export function leavesRegistry(name, spec) {
  const value = String(spec).trim();
  if (/^(workspace|catalog):/.test(value)) return false;
  if (value.startsWith("npm:")) return value.slice(4).replace(/^(@?[^@]+).*$/, "$1") !== name;
  return value.includes(":") || value.includes("/");
}

/**
 * The prerelease a registry specifier names (`5.0.0-beta.2`, `^2.0.0-rc.1`), or null. pnpm can add one
 * on its own, when the stable release is younger than minimumReleaseAge.
 */
export function prereleaseIn(name, spec) {
  if (/^workspace:/.test(String(spec).trim()) || leavesRegistry(name, spec)) return null;
  return /\d+\.\d+\.\d+-[\w.-]+/.exec(String(spec))?.[0] ?? null;
}

// ---------- risk tiers (docs/harness/README.md › Who reviews what) ----------

export const TIERS = ["low", "normal", "high"];

/** Plan lines the staged change works on: in progress, or completed by this change. */
export function stagedWorkedLines() {
  try {
    const head = readPlanAt("HEAD");
    const before = new Map(head ? lines(head).map((l) => [l.id, l.status]) : []);
    return lines(readPlanStaged()).filter(
      (l) => l.status === "in_progress" || (DONE.has(l.status) && !DONE.has(before.get(l.id))),
    );
  } catch {
    return [];
  }
}

/** Dependencies ({ name, spec, path }) the manifests at `to` (a commit, or ":" for the index) declare and `from` did not. */
export function addedDependencies(from, to) {
  const known = declaredDependencies(from);
  const added = [];
  for (const path of manifestPaths(to))
    for (const [name, spec] of manifestDependencies(readManifest(path, to)))
      if (!known.has(name) && !added.some((a) => a.name === name)) added.push({ name, spec, path });
  return added;
}

/**
 * Why a change is risky, deterministically (ADR-0018). `from`..`to` is a range, or `to` = ":" for the
 * staged change. Each reason has a key and a tier; the change's tier is the highest of them, `low`
 * when every file is in `review.lowPaths`, `normal` otherwise.
 */
export function riskReasons({ from, to, worked }) {
  const { review } = config();
  const range = to === ":" ? ["--cached", from] : [from, to];
  const stat = git(["-c", "core.quotePath=false", "diff", "--numstat", "--no-renames", ...range], {
    allowFail: true,
  });
  const files = (stat ? stat.split("\n") : []).map((row) => {
    const [added, deleted, path] = row.split("\t");
    return { path, lines: (Number(added) || 0) + (Number(deleted) || 0) }; // "-": binary
  });
  const reasons = [];
  for (const file of files)
    for (const zone of review.zones)
      if (matchesAny(file.path, zone.paths))
        reasons.push({
          kind: "zone",
          key: `zone ${zone.name} ${file.path}`,
          path: file.path,
          tier: zone.tier ?? "high",
          text: `zone "${zone.name}": ${file.path}`,
        });
  const counted = files.filter((f) => !matchesAny(f.path, review.ignoreForSize));
  const size = counted.reduce((sum, f) => sum + f.lines, 0);
  if (size > review.maxChangedLines)
    reasons.push({
      kind: "size",
      key: "size",
      tier: "high",
      text: `${size} changed lines > maxChangedLines ${review.maxChangedLines}: split the line`,
    });
  for (const { name, spec, path } of addedDependencies(from, to)) {
    const prerelease = prereleaseIn(name, spec);
    reasons.push({
      kind: "dependency",
      key: `dependency ${name}`,
      path,
      tier: "high",
      text: `new dependency "${name}" (${path})${prerelease ? `, a prerelease: ${prerelease}` : ""}`,
    });
  }
  for (const line of worked)
    if (line.risk === "high")
      reasons.push({
        kind: "declared",
        key: `declared ${line.id}`,
        tier: "high",
        text: `plan line ${line.id} declares "risk": "high"`,
      });
  const base = files.length && files.every((f) => matchesAny(f.path, review.lowPaths)) ? "low" : "normal";
  const tier = reasons.reduce((t, r) => (TIERS.indexOf(r.tier) > TIERS.indexOf(t) ? r.tier : t), base);
  return { tier, reasons, files, size };
}

// ---------- paths and globs ----------

/** Minimal glob → RegExp: `**` any depth, `*` within a segment, `?` one char. Anchored, `/`-separated. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(path, globs) {
  return globs.some((g) => globToRegExp(g).test(path));
}

/** Static prefix of a glob ("src/a/**" → "src/a/"). Two globs may overlap when one prefix starts the other. */
export function staticPrefix(glob) {
  const index = glob.search(/[*?[]/);
  return index === -1 ? glob : glob.slice(0, index);
}

export function globsMayOverlap(a, b) {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}

/** Conservative: unknown `touches` overlaps everything. */
export function touchesOverlap(lineA, lineB) {
  if (!lineA.touches?.length || !lineB.touches?.length) return true;
  return lineA.touches.some((a) => lineB.touches.some((b) => globsMayOverlap(a, b)));
}

/**
 * The one real name of a path: links and Windows short names (SAISON~1) resolved. A file that does not
 * exist yet is named from its nearest existing parent.
 */
export function realPath(path) {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realPath(parent), basename(absolute));
  }
}

/**
 * Path relative to the repo root with `/` separators, or null when outside the repo. A path that looks
 * outside is compared by real name: a repository opened through a link or a short path has two names.
 */
export function repoPath(path, root = repoRoot()) {
  const absolute = resolve(root, path);
  return pathInside(root, absolute) ?? pathInside(realPath(root), realPath(absolute));
}

function pathInside(root, absolute) {
  const rel = relative(root, absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null; // absolute: another Windows drive
  return rel.split(sep).join("/");
}

export function isTestFile(path) {
  return new RegExp(config().tests.filePattern).test(path);
}

export function walk(dir, predicate, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, predicate, acc);
    else if (predicate(path)) acc.push(path);
  }
  return acc;
}

export function fail(title, problems) {
  console.error(`\n✖ ${title}`);
  for (const p of problems) console.error(`  - ${p}`);
  console.error("");
  process.exit(1);
}

// ---------- event journal (docs/harness/events.md) ----------
// One JSON line per gate refusal, and per human override that suppressed at least one problem, in a
// local file inside the git directory, shared by every worktree and never committed. Fail-open: the
// journal never changes a gate's exit code or output.

const MAX_PROBLEMS = 20;
const MAX_BYTES = 4000;

/** Absolute path of the journal ($GIT_COMMON_DIR/common/harness/events.jsonl), or null outside git. */
export function journalPath() {
  const path = git(["rev-parse", "--git-path", "common/harness/events.jsonl"], { allowFail: true });
  return path ? resolve(path) : null; // git prints it relative to the current directory
}

/** Records the refusal, then prints the messages and exits 1. Problems are { rule, message, path? }. */
export function refuse(gate, title, problems, context = {}) {
  record({ ...context, event: "refusal", gate, problems });
  fail(
    title,
    problems.map((p) => p.message),
  );
}

/**
 * Records the problems a human variable suppressed in a run that passed; nothing when none was, and
 * nothing for the repository's first commit, which is the harness itself.
 */
export function recordOverride(gate, suppressed, context = {}) {
  if (!suppressed.length) return;
  if (git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true }) === null) return;
  record({ ...context, event: "override", gate, problems: suppressed });
}

export function record({ event, gate, problems, line, actor, session, via }) {
  try {
    if (config().events.enabled === false) return;
    const path = journalPath();
    if (!path) return;
    const kept = problems.map(({ rule, path: file }) => (file ? { rule, path: file } : { rule }));
    const entry = {
      v: 1,
      ts: new Date().toISOString(),
      event,
      gate,
      problems: kept.slice(0, MAX_PROBLEMS),
      dropped: Math.max(0, kept.length - MAX_PROBLEMS),
      line: line === undefined ? currentLine() : line,
      branch: git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true }),
      head: git(["rev-parse", "--short", "HEAD"], { allowFail: true }),
      actor: actor ?? detectActor(),
      session: session ?? detectSession(),
      via: via ?? (process.env.HARNESS_VIA || "cli"),
    };
    let text = JSON.stringify(entry);
    while (Buffer.byteLength(text) > MAX_BYTES && entry.problems.length) {
      entry.problems.pop();
      entry.dropped++;
      text = JSON.stringify(entry);
    }
    appendLine(path, text);
  } catch {
    // Fail-open, silently: a gate's output is the same with or without the journal.
  }
}

/** Appends a runner event (`session`, `run`) to the journal. Fail-open, like record(). */
export function appendEvent(fields) {
  try {
    if (config().events.enabled === false) return;
    const path = journalPath();
    if (!path) return;
    appendLine(path, JSON.stringify({ v: 1, ts: new Date().toISOString(), ...fields }));
  } catch {
    // The journal never changes what the runner does.
  }
}

function appendLine(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${text}\n`);
}

/** Plan line being worked on: the lane's, the one whose status this change moves, or the one in progress. */
function currentLine() {
  try {
    const { lanes, planIdPattern } = config();
    const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true }) ?? "";
    const id = branch.slice(lanes.branchPrefix.length);
    if (branch.startsWith(lanes.branchPrefix) && new RegExp(`^${planIdPattern}$`).test(id)) return id;
    const head = readPlanAt("HEAD");
    const before = new Map(head ? lines(head).map((l) => [l.id, l.status]) : []);
    const moved = lines(readPlanStaged()).filter(
      (l) => before.has(l.id) && before.get(l.id) !== l.status && STARTED.has(l.status),
    );
    if (moved.length === 1) return moved[0].id;
    const open = lines(readPlanWorkingTree()).filter((l) => l.status === "in_progress");
    return open.length === 1 ? open[0].id : null;
  } catch {
    return null;
  }
}

// Agent markers, as agent-detection libraries list them (docs/harness-support.md). Best effort: an
// unknown actor is recorded as "unknown", never as a human.
const AGENT_MARKERS = [
  ["claude-code", ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]],
  ["codex", ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI"]],
  ["gemini-cli", ["GEMINI_CLI"]],
  ["cursor", ["CURSOR_AGENT"]],
];

export function detectActor(env = process.env) {
  const declared = (env.AGENT || env.AI_AGENT || "").toLowerCase(); // agents.md #136, @vercel/detect-agent
  if (declared && !/^(1|true)$/.test(declared)) {
    // Values may carry a version (claude-code@2.1, claude-code_2-1-352_agent): keep the agent's name.
    const known = [...AGENT_MARKERS.map(([name]) => name), "github-copilot", "claude", "gemini"];
    const name = known.find((k) => declared.startsWith(k));
    if (name) return { claude: "claude-code", gemini: "gemini-cli" }[name] ?? name;
    return declared.replace(/[^a-z0-9.-]+/g, "-").slice(0, 40);
  }
  for (const [name, markers] of AGENT_MARKERS) if (markers.some((m) => env[m])) return name;
  return "unknown";
}

export function detectSession(env = process.env) {
  return env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || null;
}
