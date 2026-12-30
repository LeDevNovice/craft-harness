// Pre-tool-use hook shared by the harness adapters (Claude Code and Cursor via .claude/settings.json,
// Codex via .codex/hooks.json, Gemini CLI via .gemini/settings.json).
// Refuses, before it happens, an edit to a human-owned file or a command that bypasses or weakens the
// gates. It is a convenience: the git hooks and CI stay the authority for every harness.
// Protocol: JSON on stdin; exit 2 + reason on stderr refuses the call (Claude Code, Codex, Gemini CLI);
// Cursor's beforeShellExecution gets a JSON permission answer on stdout.
import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  HUMAN_VARIABLES,
  config,
  declaredDependencies,
  detectActor,
  journalPath,
  lineText,
  lines,
  matchesAny,
  namesPackage,
  readPlanWorkingTree,
  readyLines,
  realPath,
  record,
  repoPath,
  repoRoot,
} from "./lib.mjs";

const BUILT_IN_FORBIDDEN = [
  // git accepts any unambiguous prefix of a long option (--no-ver) and clustered short flags (-nm).
  [
    /--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?\b|\bgit\s+commit\b[^|;&]*\s-[a-zA-Z]*n[a-zA-Z]*\b/,
    "bypassing git hooks",
    "hook.bypass-hooks",
  ],
  [/\bgit\s+push\b[^|;&]*\s(--force\b|--force-with-lease\b|-f\b)/, "force push", "hook.force-push"],
  [
    /\bgit\s+(reset\s+--hard|rebase\b|filter-branch|filter-repo|commit\b[^|;&]*--amend)/,
    "rewriting history",
    "hook.rewrite-history",
  ],
  [/\bgit\s+branch\b[^|;&]*\s-D\b/, "force-deleting a branch", "hook.branch-force-delete"],
  [/\bgit\s+clean\b[^|;&]*\s-[a-zA-Z]*f/, "deleting untracked files", "hook.clean"],
  // git config keys are case-insensitive: core.hookspath is the same key.
  [/\bcore\.hookspath\b/i, "changing the git hooks path", "hook.hooks-path"],
  [new RegExp(`\\b(${HUMAN_VARIABLES.join("|")})=`), "human-only override variable", "hook.human-variable"],
  // The unattended runner starts sessions; a session must not start more (ADR-0020).
  [/(^|[\s/"'=])run\.mjs\b/, "starting the unattended runner, a human action", "hook.runner"],
];

let input = "";
for await (const chunk of process.stdin) input += chunk;
const payload = JSON.parse(input || "{}");
const root = repoRoot();
const { ownedPaths, forbiddenCommands } = config();
const forbidden = [
  ...BUILT_IN_FORBIDDEN,
  ...forbiddenCommands.map(({ pattern, reason }) => [new RegExp(pattern), reason, "hook.forbidden-command"]),
];

const event = payload.hook_event_name;
const tool = payload.tool_name;
const args = payload.tool_input ?? {};

// The journal (docs/harness/events.md) is the evidence of the agent's own refusals: refuse writing it.
const journalFile = journalPath();
const journal = journalFile && realPath(journalFile);
const gitCommonDir = journal ? dirname(dirname(dirname(journal))) : null;

// Commands that add a package to the project or download and run one. Value-taking flags are listed
// so that their value is not read as a package name. Heuristic, like writeTargets: the guard decides.
const INSTALLERS = [
  [["pnpm"], ["add", "install", "i", "dlx"]],
  [["npm"], ["install", "i", "add", "isntall"]],
  [["yarn"], ["add", "dlx"]],
  [["bun"], ["add", "x"]],
  [["pnpx", "npx", "bunx"], [null]],
  [["pip", "pip3"], ["install"]],
  [["uv"], ["add", ["pip", "install"]]],
  [["poetry"], ["add"]],
  [["cargo"], ["add", "install"]],
  [["go"], ["get", "install"]],
];
const VALUE_FLAGS = new Set([
  "--filter",
  "-F",
  "-C",
  "--dir",
  "--prefix",
  "--registry",
  "-r",
  "--requirement",
  "-c",
  "--constraint",
  "-i",
  "--index-url",
  "--extra-index-url",
  "--target",
  "-t",
  "--workspace",
  "-w",
  "--group",
  "-G",
  "--python",
  "--call",
]);

if (event === "beforeShellExecution") {
  // Cursor: command at top level, answer on stdout.
  const found = commandProblem(String(payload.command ?? ""));
  if (found) recordRefusal(found);
  console.log(
    JSON.stringify(
      found
        ? { permission: "deny", user_message: found.why, agent_message: refusal(found) }
        : { permission: "allow" },
    ),
  );
  process.exit(0);
}

const problem = ["Edit", "Write", "MultiEdit", "NotebookEdit", "write_file", "replace"].includes(tool)
  ? pathProblem(args.file_path ?? args.notebook_path ?? args.path) // `path`: Copilot CLI edits
  : tool === "apply_patch"
    ? patchProblem(String(args.command ?? args.input ?? args.patch ?? ""))
    : tool === "Bash" || tool === "Shell" || tool === "run_shell_command"
      ? commandProblem(String(args.command ?? ""))
      : null;
if (problem) {
  recordRefusal(problem);
  console.error(refusal(problem));
  process.exit(2);
}
process.exit(0);

/** `fix`: what the agent may do about it itself; without one, it stops. */
function refusal({ why, fix = "Stop and report to the human instead (AGENTS.md › Boundaries)" }) {
  return `Refused by scripts/harness/agent-hook.mjs: ${why}. ${fix}.`;
}

/** Rule id and path only: the command text and the edit never reach the journal. */
function recordRefusal({ rule, path }) {
  record({
    event: "refusal",
    gate: "agent-hook",
    problems: [{ rule, path }],
    actor: hookActor(),
    session: payload.session_id ?? payload.conversation_id ?? undefined,
    via: "hook",
  });
}

/** The protocol names the harness; otherwise its environment markers; else unknown. */
function hookActor() {
  if (event === "BeforeTool") return "gemini-cli";
  if (event === "beforeShellExecution") return "cursor";
  if (tool === "apply_patch") return "codex";
  const fromEnvironment = detectActor();
  if (fromEnvironment !== "unknown") return fromEnvironment;
  return process.env.CLAUDE_PROJECT_DIR ? "claude-code" : "unknown";
}

function pathProblem(path) {
  if (!path) return null;
  if (journal && realPath(resolve(root, String(path))) === journal)
    return { rule: "hook.journal", why: "the event journal is written by the gates only" };
  const rel = repoPath(String(path), root);
  return rel && matchesAny(rel, ownedPaths)
    ? { rule: "hook.owned-file", path: rel, why: `${rel} is a human-owned file` }
    : null;
}

function patchProblem(patch) {
  // Codex apply_patch envelope: "*** Add File: p", "*** Update File: p", "*** Delete File: p", "*** Move to: p".
  for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
    const found = pathProblem(match[1].trim());
    if (found) return found;
  }
  return null;
}

function commandProblem(command) {
  for (const [re, why, rule] of forbidden) if (re.test(command)) return { rule, why };
  const unplanned = installedPackages(command)
    .filter((name) => !planned(name))
    .map((name) => ({ name, next: nextLineNaming(name) }));
  const unnamed = unplanned.find(({ next }) => !next);
  if (unnamed)
    return {
      rule: "hook.dependency-install",
      why: `installing or running "${unnamed.name}", which no manifest declares and the plan line does not name — a dependency is the human's decision: stop and report it (skill decide)`,
    };
  if (unplanned.length) {
    const [{ name, next }] = unplanned;
    return {
      rule: "hook.dependency-install",
      why: `installing or running "${name}", named by ${next}, which is not in progress`,
      fix: `If ${next} is the line you are working on, set its status to "in_progress" in ${config().plan} first, then run the command again`,
    };
  }
  // Heuristic: a shell write whose target is a human-owned path or the journal. The gates catch the rest.
  for (const { target, removes } of writeTargets(command)) {
    const absolute = realPath(resolve(root, target));
    if (journal && (absolute === journal || (removes && encloses(absolute, journal))))
      return { rule: "hook.journal", why: "the event journal is written by the gates only" };
    const rel = repoPath(target, root);
    if (rel && matchesAny(rel, ownedPaths))
      return { rule: "hook.shell-write-owned", path: rel, why: `shell write to ${rel}, a human-owned file` };
  }
  return null;
}

/** A directory inside the git directory that contains the file (rm -r .git/common, rm -rf .git). */
function encloses(directory, file) {
  return (
    (directory === gitCommonDir || directory.startsWith(gitCommonDir + sep)) &&
    file.startsWith(directory + sep)
  );
}

/** Paths a command writes to: redirections, tee, in-place editors, rm/truncate/chmod, last arg of mv/cp/ln. */
function writeTargets(command) {
  const targets = [];
  const unquote = (word) => word.replace(/^["']|["']$/g, "");
  for (const match of command.matchAll(/>>?\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/g))
    targets.push({ target: unquote(match[1]) });
  for (const segment of withoutRedirections(command).split(/&&|\|\||[;|&]/)) {
    // A quoted path keeps its spaces: "C:/Users/First Last/project/AGENTS.md".
    const words = (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(unquote).filter(Boolean);
    const operands = words.slice(1).filter((w) => !w.startsWith("-"));
    const name = words[0];
    const add = (paths, removes = false) => targets.push(...paths.map((target) => ({ target, removes })));
    if (["rm", "unlink"].includes(name)) add(operands, true);
    else if (["tee", "truncate", "chmod"].includes(name)) add(operands);
    else if (name === "mv" && operands.length) add(operands, true);
    else if (["cp", "ln", "install"].includes(name) && operands.length) add(operands.slice(-1));
    else if ((name === "sed" || name === "perl") && words.some((w) => /^-[a-zA-Z]*i/.test(w)))
      add(operands.slice(1));
  }
  return targets;
}

/**
 * The command without its redirections (`2>&1`, `> file`, `&>file`, `<file`): their `&` is no command
 * separator and their target no argument. Quoted text is left as it is ("requests>=2").
 */
function withoutRedirections(command) {
  return command.replace(
    /("[^"]*"|'[^']*')|(?:&|(?<![^\s;&|()])\d+)?(?:>>|>\||<<<|<<-?|<>|[<>])&?[ \t]*(?:"[^"]*"|'[^']*'|\\.|[^\s;&|<>()"'\\])+/g,
    (_, quoted) => quoted ?? " ",
  );
}

/** Declared by a manifest, already installed as a local binary (npx tsc), or named by the line in progress. */
function planned(name) {
  planned.declared ??= declaredDependencies(null);
  if (planned.declared.has(name) || existsSync(join(root, "node_modules", ".bin", name))) return true;
  try {
    planned.text ??= lines(readPlanWorkingTree())
      .filter((l) => l.status === "in_progress")
      .map(lineText)
      .join("\n");
  } catch {
    planned.text = "";
  }
  return namesPackage(planned.text, name);
}

/**
 * The id of a line the agent could start now and that names the package, or undefined. Only when no
 * line is in progress: otherwise the advice would be to start another line to get a package.
 */
function nextLineNaming(name) {
  try {
    const all = lines(readPlanWorkingTree());
    if (all.some((l) => l.status === "in_progress")) return undefined;
    return readyLines(all).find((l) => namesPackage(lineText(l), name))?.id;
  } catch {
    return undefined;
  }
}

/** Package names a command would add or run, without versions. */
function installedPackages(command) {
  const names = [];
  for (const segment of withoutRedirections(command).split(/&&|\|\||[;|&\n]/)) {
    let words = segment
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    while (words.length && (/^\w+=/.test(words[0]) || words[0] === "sudo")) words = words.slice(1);
    if (words[0] === "python" || words[0] === "python3") words = words[1] === "-m" ? words.slice(2) : [];
    for (const [tools, subcommands] of INSTALLERS) {
      if (!tools.includes(words[0])) continue;
      for (const sub of subcommands) {
        const path = sub === null ? [] : [sub].flat();
        const at = path.length ? subcommandIndex(words, path) : 1;
        if (at < 0) continue;
        names.push(
          ...operands(words.slice(at), words[0], words[at - 1] === "dlx" || sub === null || sub === "x"),
        );
      }
    }
  }
  return [...new Set(names)];
}

/** Index of the first word after `path` (e.g. ["pip", "install"]) once flags are skipped, or -1. */
function subcommandIndex(words, path) {
  let i = 1;
  for (const expected of path) {
    while (i < words.length && words[i].startsWith("-")) i += VALUE_FLAGS.has(words[i]) ? 2 : 1;
    if (words[i] !== expected) return -1;
    i++;
  }
  return i;
}

function operands(rest, tool, firstOnly) {
  const found = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === "--") break;
    if (word.startsWith("-")) {
      const [flag, value] = word.split("=");
      if (["-p", "--package"].includes(flag)) found.push(packageName(value ?? rest[++i], tool));
      else if (VALUE_FLAGS.has(flag) && value === undefined) i++;
      continue;
    }
    const name = packageName(word, tool);
    if (name) found.push(name);
    if (firstOnly) break; // npx <pkg> <args…>: the rest are the package's arguments
  }
  return found.filter(Boolean);
}

/** `zod@3`, `@types/node@22`, `requests==2.0`, `requests[socks]`, `mod@v1` → the package name; local paths → null. */
function packageName(spec, tool) {
  if (!spec || /^[./~]/.test(spec) || /^[a-z+]+:/i.test(spec)) return null;
  if (["pip", "pip3", "uv", "poetry", "python", "python3"].includes(tool))
    return spec.split(/[\[=<>!~;@ ]/)[0].toLowerCase() || null;
  if (tool === "go") return spec.split("@")[0];
  return spec.startsWith("@") ? `@${spec.slice(1).split("@")[0]}` : spec.split("@")[0];
}
