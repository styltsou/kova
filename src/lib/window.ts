import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Thin wrappers over the native window. Folio draws its own title bar, so these are the only
 * places that talk to the window. Outside Tauri (tests, plain browser) every call is a no-op.
 */
export const inNativeShell = (): boolean => isTauri();

async function run(action: (window: ReturnType<typeof getCurrentWindow>) => Promise<unknown>) {
  if (!isTauri()) return;
  try {
    await action(getCurrentWindow());
  } catch (error) {
    console.warn("Window action failed:", error);
  }
}

export const minimizeWindow = () => run((window) => window.minimize());
export const toggleMaximizeWindow = () => run((window) => window.toggleMaximize());
export const closeWindow = () => run((window) => window.close());
export const startWindowDrag = () => run((window) => window.startDragging());
