// Pre-tool-use hook shared by the harness adapters (Claude Code and Cursor via .claude/settings.json,
// Codex via .codex/hooks.json, Gemini CLI via .gemini/settings.json).
// Refuses, before it happens, an edit to a human-owned file or a command that bypasses or weakens the
// gates. It is a convenience: the git hooks and CI stay the authority for every harness.
// Protocol: JSON on stdin; exit 2 + reason on stderr refuses the call (Claude Code, Codex, Gemini CLI);
// Cursor's beforeShellExecution gets a JSON permission answer on stdout.
import { dirname, resolve, sep } from "node:path";
import {
  HUMAN_VARIABLES,
  config,
  detectActor,
  journalPath,
  matchesAny,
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
const journal = journalPath();
const gitCommonDir = journal ? dirname(dirname(dirname(journal))) : null;

if (event === "beforeShellExecution") {
  // Cursor: command at top level, answer on stdout.
  const found = commandProblem(String(payload.command ?? ""));
  if (found) recordRefusal(found);
  console.log(
    JSON.stringify(
      found
        ? { permission: "deny", user_message: found.why, agent_message: refusal(found.why) }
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
  console.error(refusal(problem.why));
  process.exit(2);
}
process.exit(0);

function refusal(why) {
  return `Refused by scripts/harness/agent-hook.mjs: ${why}. Stop and report to the human instead (AGENTS.md › Boundaries).`;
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
  if (journal && resolve(root, String(path)) === journal)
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
  // Heuristic: a shell write whose target is a human-owned path or the journal. The gates catch the rest.
  for (const { target, removes } of writeTargets(command)) {
    const absolute = resolve(root, target);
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
  for (const match of command.matchAll(/>>?\s*([^\s;&|<>]+)/g)) targets.push({ target: match[1] });
  for (const segment of command.split(/&&|\|\||[;|&]/)) {
    const words = segment
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    const operands = words.slice(1).filter((w) => !w.startsWith("-") && !w.startsWith(">"));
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
