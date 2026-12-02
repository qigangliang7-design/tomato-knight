import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/browser",
  timeout: 60000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3100",
    headless: true,
    channel: "chrome",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:3100/api/health",
    timeout: 60000,
    reuseExistingServer: false,
    env: {
      PORT: "3100",
      DATA_DIR: ".data/e2e-" + Date.now(),
      SETUP_TOKEN: "e2e-only-setup-token",
      APP_ORIGIN: "http://127.0.0.1:3100",
    },
  },
});
