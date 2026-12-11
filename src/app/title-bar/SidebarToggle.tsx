import type { RefObject } from "react";
import { Tip } from "@/components/ui/tooltip";
import { plainIconButton } from "@/components/shared/title-bar-button";
import { SidebarToggleIcon } from "@/components/shared/sidebar-toggle-icon";
import { useUIStore } from "@/stores/ui-store";

/** Collapses or previews the sidebar; disabled while a photo is open. */
export function SidebarToggle({
  leadingRef,
  onHoverChange,
}: {
  leadingRef: RefObject<HTMLDivElement | null>;
  onHoverChange: (hovering: boolean) => void;
}) {
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const sidebarPeek = useUIStore((state) => state.sidebarPeek);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const viewerPath = useUIStore((state) => state.viewerPath);
  // The peek shows the expanded layout while the pointer is on the toggle or the panel.
  const sidebarShown = (!sidebarCollapsed || sidebarPeek) && viewerPath === null;

  return (
    <Tip label="Toggle sidebar" shortcut="Ctrl B">
      <button
        type="button"
        aria-label={sidebarCollapsed || viewerPath !== null ? "Expand sidebar" : "Collapse sidebar"}
        aria-expanded={sidebarShown}
        aria-controls="app-sidebar"
        onClick={toggleSidebar}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") onHoverChange(true);
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") onHoverChange(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch") return;
          // Still on the menu or history over the preview: the group above keeps it open.
          const next = event.relatedTarget;
          const staying =
            useUIStore.getState().sidebarPeek &&
            next instanceof Node &&
            leadingRef.current?.contains(next);
          if (!staying) onHoverChange(false);
        }}
        // Disabled (dimmed, no hover, out of the tab order) while a photo is open: the viewer
        // temporarily hides the sidebar without changing its saved state.
        disabled={viewerPath !== null}
        className={plainIconButton}
      >
        <SidebarToggleIcon expanded={sidebarShown} />
      </button>
    </Tip>
  );
}
