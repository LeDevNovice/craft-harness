// Builds a self-contained prompt for a fresh-context reviewer: the review instructions, the plan line,
// the exact text of the requirements it cites, and the diff — nothing from the implementing session.
//   node scripts/harness/review-prompt.mjs [--line <id>] [--range <a>..<b>]
// Default: the line in progress, its preparatory refactor commits and the staged diff. Pipe it into any headless agent, for example
//   node scripts/harness/review-prompt.mjs | claude -p
//   node scripts/harness/review-prompt.mjs | codex exec -
// or give it to a subagent that has not seen the session.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  changedRequirements,
  config,
  fail,
  git,
  lineText,
  lines,
  readPlanWorkingTree,
  repoRoot,
  requirementDefinitions,
  requirementIdsIn,
} from "./lib.mjs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const root = repoRoot();

const all = lines(readPlanWorkingTree());
const lineId = option("--line") ?? all.find((l) => l.status === "in_progress")?.id;
const line = all.find((l) => l.id === lineId);
if (!line) fail("no plan line to review", ["pass --line <id>, or mark the line in_progress"]);

const range = option("--range");
const diff = range ? git(["diff", range]) : git(["diff", "--staged"]);
if (!diff) fail("empty diff", [range ? `nothing in ${range}` : "stage the change first (git add -A)"]);

// The refactor that prepared the line is already committed (trailer "<id>a"), and nobody else reviews it
// before the checkpoint. A range shows its own commits.
const trailer = `^Plan: ${line.id.replaceAll(".", "\\.")}a$`;
const refactors = range ? "" : git(["log", "--reverse", "--format=%H", "-E", `--grep=${trailer}`]);
const refactorSections = refactors
  .split("\n")
  .filter(Boolean)
  .map(
    (sha) => `# Preparatory refactor, already committed: ${git(["log", "-1", "--format=%h %s", sha])}

\`\`\`diff
${git(["show", "--format=", sha])}
\`\`\`

`,
  )
  .join("");

const skillPath = join(root, ".agents/skills/review-change/SKILL.md");
const instructions = existsSync(skillPath)
  ? readFileSync(skillPath, "utf8").replace(/^---[\s\S]*?---\s*/, "")
  : "";

// A reviewer given half a rule can approve a wrong change: quote each one whole, or refuse.
const requirementsFile = config().requirements.file;
const requirementsPath = join(root, requirementsFile);
const definitions = requirementDefinitions(
  existsSync(requirementsPath) ? readFileSync(requirementsPath, "utf8") : "",
);
const citedIds = requirementIdsIn(lineText(line));
const undefinedIds = citedIds.filter((id) => !definitions.has(id));
if (undefinedIds.length)
  fail(`the requirements ${line.id} cites cannot be quoted`, [
    ...undefinedIds.map((id) => `${id} is not defined in ${requirementsFile}`),
    `a definition opens a list item ("- **${undefinedIds[0]}** …"), a heading or a table row with the id`,
  ]);

const changed = changedRequirements(line);
console.log(`${instructions}

# Plan line ${line.id}

- message: ${line.message}
- content: ${line.content}
- verification: ${line.verification}${changed.length ? `\n- changes the delivered requirement(s) ${changed.join(", ")}: their tests are to be rewritten` : ""}

# Requirements it cites (exact text, from ${requirementsFile})

${citedIds.map((id) => definitions.get(id)).join("\n") || "(none)"}

${refactorSections}# Diff under review

\`\`\`diff
${diff}
\`\`\`
`);
