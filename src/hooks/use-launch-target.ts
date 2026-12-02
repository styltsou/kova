import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { launchTarget } from "@/lib/bindings";
import { isTauri } from "@/lib/tauri";
import { useUIStore } from "@/stores/ui-store";
import type { LaunchTarget } from "@/types/gallery";

/**
 * "Open with": show what Folio was launched with, and whatever a later launch forwards to this
 * window (the single-instance plugin hands it over instead of opening a second window).
 */
export function useLaunchTarget(): void {
  useEffect(() => {
    let cancelled = false;
    const open = (target: LaunchTarget | null) => {
      if (target) useUIStore.getState().openTarget(target.folder, target.file);
    };

    // Not guarded by `cancelled`: Rust hands the launch target out once, and the development
    // build runs this effect twice, so the first run's answer is the only one there is.
    launchTarget()
      .then(open)
      .catch(() => undefined);

    let stop: (() => void) | undefined;
    if (isTauri()) {
      void listen<LaunchTarget>("open-target", (event) => {
        if (!cancelled) open(event.payload);
      }).then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      });
    }

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
}
