import {
  ArrowUpDown,
  FolderOpen,
  Images,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  PanelLeft,
  Settings,
  Video,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { Command, CommandGroup } from "@/features/palette/commands/types";
import { useSearchStore } from "@/features/search/search-store";
import { videoSupport } from "@/lib/features";
import { useUIStore } from "@/stores/ui-store";

export function viewGroup(inViewer: boolean): CommandGroup {
  const ui = useUIStore.getState();
  const commands: Command[] = [];
  if (!inViewer) {
    const allPhotos = ui.viewMode === "allPhotos";
    const masonry = ui.layout === "masonry";
    commands.push(
      {
        id: "browse",
        label: allPhotos ? "Turn off flat view" : "Turn on flat view",
        keywords: ["all photos", "subfolders", "folders"],
        icon: allPhotos ? FolderOpen : Images,
        keys: "Ctrl 1",
        run: () => {
          useSearchStore.getState().leave();
          useUIStore.getState().setViewMode(allPhotos ? "folders" : "allPhotos");
        },
      },
      {
        id: "layout",
        label: masonry ? "Use grid layout" : "Use masonry layout",
        icon: masonry ? LayoutGrid : LayoutDashboard,
        keys: "Ctrl 2",
        run: () => useUIStore.getState().setLayout(masonry ? "grid" : "masonry"),
      },
      { id: "sort", label: "Sort by", icon: ArrowUpDown, picker: "sort" },
      {
        id: "sidebar",
        label: ui.sidebarCollapsed ? "Show sidebar" : "Hide sidebar",
        icon: PanelLeft,
        keys: "Ctrl B",
        run: () => useUIStore.getState().toggleSidebar(),
      },
      {
        id: "zoom-in",
        label: "Zoom in",
        icon: ZoomIn,
        keys: "Ctrl +",
        searchOnly: true,
        run: () => useUIStore.getState().stepGridZoom(1),
      },
      {
        id: "zoom-out",
        label: "Zoom out",
        icon: ZoomOut,
        keys: "Ctrl −",
        searchOnly: true,
        run: () => useUIStore.getState().stepGridZoom(-1),
      },
    );
    if (videoSupport()) {
      commands.push({
        id: "videos",
        label: ui.showVideos ? "Hide videos" : "Show videos",
        icon: Video,
        searchOnly: true,
        run: () => useUIStore.getState().setShowVideos(!ui.showVideos),
      });
    }
  }
  commands.push(
    {
      id: "theme",
      label: "Change theme",
      keywords: ["light", "dark", "system", "appearance", "mode"],
      icon: Moon,
      picker: "theme",
    },
    {
      id: "shortcuts",
      takesFocus: true,
      label: "Keyboard shortcuts",
      icon: Keyboard,
      keys: "Ctrl /",
      run: () => useUIStore.getState().setShortcutsOpen(true),
    },
    {
      id: "settings",
      takesFocus: true,
      label: "Settings",
      icon: Settings,
      keys: "Ctrl ,",
      run: () => useUIStore.getState().setSettingsOpen(true),
    },
  );
  return { heading: "View", commands };
}
