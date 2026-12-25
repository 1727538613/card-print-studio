import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Relative base keeps the static build portable between GitHub Pages project
// sites and other free static hosts without changing application code.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    target: "es2022",
    sourcemap: false,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
