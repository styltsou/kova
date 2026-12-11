import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: true,
    restoreMocks: true,
    // The integration tests each render the whole app; several run at once, so a test can
    // spend most of its budget waiting for the CPU under load.
    testTimeout: 15_000,
    // Other checkouts (git worktrees) live under .claude; each runs its own tests.
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
});
