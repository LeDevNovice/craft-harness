import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Under mutation testing, only Stryker stops a slow test, and reports a timeout. Stopped by Vitest,
    // the test fails and the mutant counts as killed, even when nothing checks the result.
    testTimeout: process.env.STRYKER_MUTATOR_WORKER ? 0 : 5_000,
  },
});
