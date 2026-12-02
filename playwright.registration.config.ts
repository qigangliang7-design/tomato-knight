import { defineConfig } from '@playwright/test';
import base from './playwright.family.config';
export default defineConfig({...base,testMatch:'family-registration.spec.ts',webServer:{
  command:'node --import tsx scripts/test-family-browser-server.ts',url:'http://127.0.0.1:3123/api/health',reuseExistingServer:false,timeout:30000,env:{TRIAL_BROWSER_TEST:'1'},
}});
