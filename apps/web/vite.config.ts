import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// API_URL lets the dev proxy follow the API when it runs on another port (PORT=3101 pnpm dev).
const api = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": api,
      "/healthz": api,
      "/openapi.json": api,
      "/llms.txt": api,
      "/mcp": api,
      "/docs": api,
      "/auth": api,
    },
  },
});
