import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // assets/ holds vendored plugin/skill libraries with their own test suites —
    // osprey's tests live only in tests/.
    include: ["tests/**/*.test.ts"],
  },
});
