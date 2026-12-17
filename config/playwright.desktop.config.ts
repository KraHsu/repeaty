import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: '../tests/desktop',
  outputDir: '../test-results/desktop',
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['dot'], ['html', { open: 'never', outputFolder: '../playwright-report-desktop' }]]
    : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:4179/',
    locale: 'zh-CN',
    trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : undefined,
  },
  webServer: {
    cwd: '..',
    command: 'npm run preview -- --mode desktop --port 4179 --strictPort',
    url: 'http://127.0.0.1:4179/',
    reuseExistingServer: false,
  },
})
