import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSidebarPeek } from "@/app/sidebar/use-sidebar-peek";
import { useUIStore } from "@/stores/ui-store";

/** The sidebar's slide (`--dur-sidebar` in theme.css). */
const SIDEBAR_SLIDE_MS = 200;

/** The sidebar's open, collapsed and peeked state, and the shell element that hosts its motion. */
export function useShellSidebar() {
  const viewerPath = useUIStore((state) => state.viewerPath);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const sidebarPeek = useUIStore((state) => state.sidebarPeek);
  const sidebarWidth = useUIStore((state) => state.sidebarWidth);
  const viewerOpen = viewerPath !== null;
  const sidebarOpen = !sidebarCollapsed && !viewerOpen;
  const setSidebarHover = useSidebarPeek();
  const peekShown = sidebarPeek && !viewerOpen;
  // The preview covers the title bar until it has finished sliding away, so the breadcrumb does
  // not pop over it on the way out.
  const [overTitleBar, setOverTitleBar] = useState(peekShown);
  useEffect(() => {
    if (peekShown) {
      setOverTitleBar(true);
      return;
    }
    const timer = window.setTimeout(() => setOverTitleBar(false), SIDEBAR_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [peekShown]);
  // The preview belongs to the pointer; a photo opening takes the sidebar away entirely.
  useEffect(() => {
    if (viewerOpen) useUIStore.getState().setSidebarPeek(false);
  }, [viewerOpen]);
  const shellRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    // Commit both viewer entry and return to the grid before restoring manual-toggle motion.
    // Flushing here also finishes any sidebar slide interrupted by opening a photo.
    shell.style.setProperty("--dur-sidebar", "0ms");
    void shell.offsetWidth;
    shell.style.removeProperty("--dur-sidebar");
  }, [viewerOpen]);

  return {
    viewerOpen,
    sidebarCollapsed,
    sidebarOpen,
    peekShown,
    overTitleBar,
    sidebarWidth,
    shellRef,
    setSidebarHover,
  };
}
