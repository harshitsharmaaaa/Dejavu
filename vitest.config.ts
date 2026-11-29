import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Some tests spawn short-lived external processes (git/gh/pwsh detection)
    // and run full onboarding. CI runners are slower than a local machine, so
    // allow enough headroom without hiding real hangs.
    testTimeout: 15000,
    hookTimeout: 15000,
    // A single worker avoids RPC/reporting timeouts on 2-core hosted runners
    // where many DB-heavy test files otherwise run concurrently.
    pool: 'forks',
    maxWorkers: 1,
    minWorkers: 1,
  },
});
