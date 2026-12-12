import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;
// Project root with forward slashes, for watch patterns anchored to this checkout.
const root = fileURLToPath(new URL(".", import.meta.url)).replaceAll("\\", "/");

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  build: {
    rolldownOptions: {
      output: {
        // React changes rarely and is a third of the startup code; its own chunk keeps every
        // chunk under Vite's size warning. It is still loaded before the first screen.
        codeSplitting: {
          groups: [{ name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`, Rust build output (`target`, also in spikes) and the agent
      // worktrees inside `.claude` (each has its own multi-gigabyte `target`). Watching those
      // exhausts Linux's inotify watch limit (ENOSPC). They are anchored to this checkout's root
      // so a dev server run from inside a worktree still watches its own sources.
      ignored: ["**/src-tauri/**", `${root}**/target/**`, `${root}.claude/**`],
    },
  },
}));
