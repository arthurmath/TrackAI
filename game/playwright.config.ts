import { defineConfig } from '@playwright/test';

/** Not the port of the development server, which may be running at the same time. */
const PORT = 5199;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  // The game renders and simulates in real time: two races at once would slow each other down.
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1280, height: 720 },
    screenshot: 'only-on-failure',
    launchOptions: {
      // Headless Chromium renders on the CPU otherwise.
      args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [],
    },
  },
  webServer: {
    command: `npx vite --config vite.e2e.config.ts --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
  },
});
