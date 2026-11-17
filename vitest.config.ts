import { defineConfig } from 'vitest/config';

// On Windows, run through scripts/vitest.mjs (npm test), which fixes drive-letter casing.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'lib/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
