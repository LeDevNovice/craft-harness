// Mutation testing of domain code (docs/harness/README.md › Mutation testing). Human-owned: the scope
// and the thresholds decide how strong the tests must be.
/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  // Pure domain code and the shared kernel: where the business rules live, and cheap to mutate.
  mutate: ["src/**/domain/**/*.ts", "src/shared-kernel/**/*.ts", "!src/**/*.test.ts", "!src/**/testing/**"],
  // A floor only the human raises. The human excludes an equivalent mutant, with its reason:
  // `// Stryker disable next-line <Mutator>: <why no test can kill it>`.
  thresholds: { high: 90, low: 80, break: 80 },
  // Not copied to Stryker's sandbox: tests do not need them, and `.claude/skills` is a symbolic link
  // to a directory, which the sandbox copy fails on (EISDIR).
  ignorePatterns: [".agents", ".claude", ".codex", ".gemini", ".github", "docs"],
  // Fast while writing tests, not evidence: a mutant keeps its result as long as its own code and the
  // test that killed it are unchanged, even when the code around them changed. --force reuses nothing.
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  // A new project has no domain code yet.
  allowEmpty: true,
  // Stryker 10.1 reads tsconfig.json with the TypeScript 6 compiler API, which TypeScript 7 no longer
  // ships (stryker-js#6111, fixed in 10.2). Naming a missing file skips that step, which only rewrites
  // `extends` and `references` pointing outside the sandbox: this project has none. Remove this line
  // when upgrading to Stryker 10.2 or later.
  tsconfigFile: "stryker-no-tsconfig.json",
  // reports/mutation/mutation.json gives the location of each timeout, which the console only counts.
  reporters: ["clear-text", "progress", "html", "json"],
};
