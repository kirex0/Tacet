import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: { outDir: "../dist/gui", emptyOutDir: true },
  // For `npm run dev:gui`: the page comes from Vite, the API from a running gateway.
  server: { proxy: { "/v1": "http://127.0.0.1:4747", "/auth": "http://127.0.0.1:4747" } },
});
