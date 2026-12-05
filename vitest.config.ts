import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The server logs to stderr; keep test output readable.
    env: { LOG_LEVEL: 'silent' },
  },
});
