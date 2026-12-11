import { useEffect, useRef } from "react";
import { setVisible } from "@/lib/bindings";
import { isTauri } from "@/lib/tauri/tauri";

const VISIBLE_DEBOUNCE_MS = 120;

/**
 * Tell the thumbnail worker pool which images are actually on screen.
 * The change is debounced so fast scrolling does not flood IPC with priority updates.
 */
export function useVisibleThumbnails(paths: string[]): void {
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const key = paths.join("\u0000");

  useEffect(() => {
    if (!isTauri()) return;

    const timer = window.setTimeout(() => {
      void setVisible(pathsRef.current).catch(() => undefined);
    }, VISIBLE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [key]);
}
