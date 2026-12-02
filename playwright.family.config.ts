import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'tests/browser',testMatch:'family-offline.spec.ts',workers:1,timeout:30000,
  use:{baseURL:'http://127.0.0.1:3123',headless:true,channel:'chrome',trace:'retain-on-failure'},
  webServer:{command:'node --import tsx scripts/test-family-browser-server.ts',url:'http://127.0.0.1:3123/api/health',reuseExistingServer:false,timeout:30000},
});
