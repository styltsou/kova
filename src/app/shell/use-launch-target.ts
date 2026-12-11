import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useEditStore } from "@/features/edit/edit-store";
import { useToastStore } from "@/features/trash/toast-store";
import { launchTarget } from "@/lib/bindings";
import { isTauri } from "@/lib/tauri/tauri";
import { useUIStore } from "@/stores/ui-store";
import type { LaunchTarget } from "@/types/gallery";

const notify = (message: string) => useToastStore.getState().show({ kind: "info", message });

/**
 * "Open with": show what Kova was launched with, and whatever a later launch forwards to this
 * window (the single-instance plugin hands it over instead of opening a second window).
 */
export function useLaunchTarget(): void {
  useEffect(() => {
    let cancelled = false;
    const open = (target: LaunchTarget | null) => {
      if (!target) return;
      // Opening something else would silently discard an edit in progress.
      if (useEditStore.getState().session) {
        notify("Save or cancel the edit before opening something else");
        return;
      }
      useUIStore.getState().openTarget(target.folder, target.file);
    };

    // Not guarded by `cancelled`: Rust hands the launch target out once, and the development
    // build runs this effect twice, so the first run's answer is the only one there is.
    launchTarget()
      .then(open)
      .catch(() => undefined);

    const stops: Array<() => void> = [];
    const keep = (unlisten: () => void) => {
      if (cancelled) unlisten();
      else stops.push(unlisten);
    };
    if (isTauri()) {
      void listen<LaunchTarget>("open-target", (event) => {
        if (!cancelled) open(event.payload);
      }).then(keep);
      // A drop with nothing Kova can show.
      void listen("open-rejected", () => {
        if (!cancelled) notify("Drop a folder or a supported photo");
      }).then(keep);
    }

    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, []);
}
