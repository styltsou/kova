import { open } from "@tauri-apps/plugin-dialog";

/**
 * Ask the OS for a folder. Returns `null` when the dialog is dismissed.
 * The dialog plugin is the only Tauri permission granted beyond the core defaults.
 */
export async function chooseFolder(): Promise<string | null> {
  const selection = await open({ directory: true, multiple: false, title: "Open folder" });
  return typeof selection === "string" ? selection : null;
}
