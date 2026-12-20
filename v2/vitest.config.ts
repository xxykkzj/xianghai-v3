import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/**/*.test.ts', 'apps/api/**/*.test.ts', 'apps/web/**/*.test.ts', 'apps/miniprogram/**/*.test.ts', 'apps/desk-agent/**/*.test.ts', 'tools/**/*.test.ts'], exclude: ['**/integration/**', '**/node_modules/**'], testTimeout: 15000 } },
      { test: { name: 'integration', include: ['packages/**/integration/**/*.test.ts', 'apps/api/**/integration/**/*.test.ts', 'apps/miniprogram/**/integration/**/*.test.ts', 'tools/**/integration/**/*.test.ts'], globalSetup: ['./test/global-setup.ts'], fileParallelism: false, maxWorkers: 1, testTimeout: 30000, hookTimeout: 120000 } },
    ],
  },
});
