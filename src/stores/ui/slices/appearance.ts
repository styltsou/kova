import { clampSidebarWidth } from "@/stores/ui/options";
import type { Actions, UIAppearance, UISet } from "@/stores/ui/state";

/** The window's chrome: the sidebar, the theme, the dialogs, the viewer's frame. */
export function appearanceSlice(set: UISet): Actions<UIAppearance> {
  return {
    setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),
    setSidebarPeek: (sidebarPeek) => set({ sidebarPeek }),
    toggleSidebar: () =>
      set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed, sidebarPeek: false })),
    setTheme: (theme) => set({ theme }),
    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
    setAboutOpen: (aboutOpen) => set({ aboutOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    setViewerBackdrop: (viewerBackdrop) => set({ viewerBackdrop }),
    setShowThumbnailRail: (showThumbnailRail) => set({ showThumbnailRail }),
  };
}
