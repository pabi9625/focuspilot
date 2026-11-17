import { defineConfig } from 'vitest/config';

// On Windows, run through scripts/vitest.mjs (npm test), which fixes drive-letter casing.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'lib/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['lib/scheduler/**', 'lib/time/**', 'lib/checkins/**', 'lib/agent/**', 'lib/llm/**'],
      exclude: ['**/*.test.ts', '**/index.ts'],
      // CLAUDE.md: scheduler code must have full coverage.
      thresholds: { 'lib/scheduler/**': { lines: 100, functions: 95 } },
    },
  },
});
