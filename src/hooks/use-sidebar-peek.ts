import { useCallback, useEffect, useRef } from "react";
import { useUIStore } from "@/stores/ui-store";

/**
 * How long the pointer may be away from both the toggle and the panel before the peek closes.
 * It only has to cover the short trip from the toggle down into the sidebar; keeping it under
 * 150ms makes leaving the panel feel immediate.
 */
const CLOSE_DELAY_MS = 120;

/**
 * A collapsed sidebar peeks open while the pointer is on its toggle or inside the panel, then
 * slides away. The peek is visual only: `sidebarCollapsed` never changes, so clicking the toggle
 * still pins it open. The short grace period lets the pointer cross from the toggle into the panel
 * without the drawer flickering shut on the way.
 */
export function useSidebarPeek(): (hovering: boolean) => void {
  const timer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  return useCallback(
    (hovering: boolean) => {
      cancel();
      if (hovering) {
        const state = useUIStore.getState();
        if (state.sidebarCollapsed && state.viewerPath === null) state.setSidebarPeek(true);
        return;
      }
      timer.current = window.setTimeout(() => {
        timer.current = null;
        useUIStore.getState().setSidebarPeek(false);
      }, CLOSE_DELAY_MS);
    },
    [cancel],
  );
}
