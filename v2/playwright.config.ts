import { defineConfig, devices } from '@playwright/test';

const nodeCommand = process.platform === 'win32'
  ? `"${process.execPath}"`
  : "'" + process.execPath.replaceAll("'", "'\\''") + "'";

export default defineConfig({
  testDir: './apps/web/e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env['CI']),
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:5173',
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    ...(process.env['V2_TEST_SHOTS'] === 'true' ? [
      { name: 'shots', grep: /@shots\b/, use: { ...devices['Desktop Chrome'] } },
    ] : []),
    { name: 'chromium', grepInvert: /@shots\b/, use: { ...devices['Desktop Chrome'] } },
    { name: 'msedge', grepInvert: /@shots\b/, use: { ...devices['Desktop Edge'], channel: 'msedge',
      ...(process.env['V2_TEST_EDGE_EXECUTABLE'] ? { launchOptions: { executablePath: process.env['V2_TEST_EDGE_EXECUTABLE'] } } : {}),
    } },
  ],
  webServer: {
    command: `${nodeCommand} --import tsx test/e2e-server.ts`,
    url: 'http://127.0.0.1:5173',
    timeout: 120_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
