import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useEditProgressStore } from "@/features/edit/progress-store";
import { isTauri } from "@/lib/tauri/tauri";
import type { EditProgress } from "@/types/gallery";

/** Listen for batch-rotate progress from Rust and mirror it into the progress store. */
export function useEditProgressEvents(): EditProgress | null {
  const progress = useEditProgressStore((state) => state.progress);

  useEffect(() => {
    if (!isTauri()) return;

    let cancelled = false;
    let stop: (() => void) | undefined;

    void listen<EditProgress>("edit-progress", (event) => {
      useEditProgressStore.getState().set(event.payload);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  return progress;
}
