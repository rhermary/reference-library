import { defineConfig } from "vite";

// BASE_PATH is set by the GitHub Pages workflow (e.g. "/reference-library/").
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  server: { port: 5173 },
});
