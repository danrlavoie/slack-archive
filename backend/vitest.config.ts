import { defineConfig } from "vitest/config";

// The src-scoped include pattern (matching archive/vitest.config.ts) is
// what keeps compiled test copies in dist/ from running: the default
// include (`**/*.test.?s`) happily executes stale dist tests alongside
// the source, double-counting and masking breakage.
export default defineConfig({
  test: {
    globals: true,
    include: ["src/**/__tests__/**/*.test.ts"],
  },
});
