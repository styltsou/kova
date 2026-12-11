import { getVersion } from "@tauri-apps/api/app";
import packageJson from "../../package.json";
import { inNativeShell } from "@/lib/tauri/window";

let cached: string | null = null;

/**
 * The running app's version. The packaged app reports the version Tauri built it with, which is
 * the one users can quote; the manifest is the fallback for the browser preview and tests.
 */
export async function appVersion(): Promise<string> {
  if (cached !== null) return cached;
  if (inNativeShell()) {
    try {
      cached = await getVersion();
      return cached;
    } catch (error) {
      console.warn("Could not read the app version:", error);
    }
  }
  cached = packageJson.version;
  return cached;
}
