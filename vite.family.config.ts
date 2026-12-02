import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  define: { "import.meta.env.VITE_FAMILY_MODE": JSON.stringify("1") },
  server: { host: "127.0.0.1", port: 3003, strictPort: true, proxy: { "/api": "http://127.0.0.1:3002" } },
});
