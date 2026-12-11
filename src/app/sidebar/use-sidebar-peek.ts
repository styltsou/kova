import { useCallback, useEffect, useRef } from "react";
import { useUIStore } from "@/stores/ui-store";
import { hoverAllowed, onHoverReset } from "@/lib/hover";

/**
 * Intent delay before a hovered toggle reveals the panel. It keeps a pointer merely passing
 * through the title bar from flashing a whole panel open.
 */
const OPEN_DELAY_MS = 100;

/**
 * How long the pointer may be away from both the toggle and the panel before the peek closes.
 * It covers the short trip from the toggle down into the panel; keeping it under 150ms makes
 * leaving the panel feel immediate.
 */
const CLOSE_DELAY_MS = 120;

/**
 * A collapsed sidebar peeks over the gallery while the pointer rests on its toggle or inside the
 * panel, then slides away. The peek is visual only: `sidebarCollapsed` never changes, so clicking
 * the toggle still pins it open. The delays add intent on the way in and let the pointer cross
 * from the toggle into the panel without the drawer flickering shut on the way.
 */
export function useSidebarPeek(): (hovering: boolean) => void {
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);
  useEffect(
    () =>
      onHoverReset(() => {
        cancel();
        useUIStore.getState().setSidebarPeek(false);
      }),
    [cancel],
  );

  return useCallback(
    (hovering: boolean) => {
      // Fresh movement can restore hover after window blur without a new pointerenter.
      if (hovering && openTimer.current !== null) return;
      cancel();
      const state = useUIStore.getState();
      if (hovering) {
        if (!hoverAllowed()) return;
        if (!state.sidebarCollapsed || state.viewerPath !== null || state.sidebarPeek) return;
        openTimer.current = window.setTimeout(() => {
          openTimer.current = null;
          useUIStore.getState().setSidebarPeek(true);
        }, OPEN_DELAY_MS);
        return;
      }
      if (!state.sidebarPeek) return;
      closeTimer.current = window.setTimeout(() => {
        closeTimer.current = null;
        useUIStore.getState().setSidebarPeek(false);
      }, CLOSE_DELAY_MS);
    },
    [cancel],
  );
}
