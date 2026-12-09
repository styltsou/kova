import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Copy,
  CopyPlus,
  ClipboardPaste,
  FolderOpen,
  FolderPlus,
  Images,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  SquarePen,
  Trash2,
  Video,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { duplicatePhotos, pasteIntoFolder } from "@/features/grid/copy-actions";
import { copyPhotos, mediaNoun } from "@/features/grid/copy-photo";
import { copyLabel } from "@/features/grid/item-actions";
import type { GalleryItem } from "@/features/grid/items";
import { usePaletteStore } from "@/features/palette/palette-store";
import { openSearch } from "@/features/search/open-search";
import { useSearchStore } from "@/features/search/search-store";
import { refreshSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import {
  describeTrashRequest,
  requestTrash,
  rotatePhotos,
  trashRequestFor,
} from "@/features/trash/actions";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, formatCount, isPathInside, parentPath, toastName } from "@/lib/format";
import { queryClient } from "@/lib/query-client";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry } from "@/types/gallery";
import type { SearchStatus } from "@/types/search";

export interface Command {
  id: string;
  label: string;
  /** Other words that find it when typed. */
  keywords?: string[];
  icon: LucideIcon;
  /** Space-separated keys, as `Shortcut` draws them. */
  keys?: string;
  destructive?: boolean;
  /** Only listed once something is typed. */
  searchOnly?: boolean;
  /** The command puts the keyboard somewhere itself (a field or a dialog). */
  takesFocus?: boolean;
  /** Opens a list inside the palette instead of closing it. */
  picker?: "sort" | "theme";
  /** Asks for more in a dialog before doing anything. */
  opens?: boolean;
  run?: () => void;
}

export interface CommandGroup {
  heading: string;
  /** What the group's commands act on, shown beside its heading. */
  subject?: string;
  commands: Command[];
}

export interface CommandContext {
  /** What the grid (or viewer) is stepping through. */
  items: GalleryItem[];
  searchStatus: SearchStatus | undefined;
  onOpenFolderDialog: () => void;
}

const editable = (entry: FileEntry) => !isVideoKind(entry.kind) && entry.kind !== "gif";

/**
 * The open photo, or the selection. Photo commands need photos; Move to Trash also takes the
 * selected folders, so a folder-only selection still gets the group (with only that command).
 */
function photoGroup(items: GalleryItem[]): CommandGroup | null {
  const { viewerPath, selectedPaths } = useUIStore.getState();
  const chosen = new Set(viewerPath ? [viewerPath] : selectedPaths);
  const entries = items.flatMap((item) =>
    item.kind === "image" && chosen.has(item.entry.path) ? [item.entry] : [],
  );
  const folders = viewerPath ? [] : trashRequestFor(items, selectedPaths).folders;
  const [first] = entries;
  const [firstFolder] = folders;
  if (!first && !firstFolder) return null;

  const single = entries.length === 1 && folders.length === 0 ? (first ?? null) : null;
  const rotatable = entries.filter(editable).map((entry) => entry.path);
  const skippedVideos = entries.filter((entry) => isVideoKind(entry.kind)).length;
  const commands: Command[] = [];

  if (single && editable(single)) {
    commands.push({
      id: "edit",
      takesFocus: true,
      label: "Edit photo",
      icon: Pencil,
      keys: "E",
      run: () => {
        useUIStore.getState().openViewer(single.path);
        usePaletteStore.getState().requestViewer({ kind: "edit", path: single.path });
      },
    });
  }
  if (rotatable.length > 0) {
    commands.push(
      {
        id: "rotate-right",
        label: "Rotate right",
        icon: RotateCw,
        keys: "R",
        run: () => void rotatePhotos(rotatable, true, skippedVideos),
      },
      {
        id: "rotate-left",
        label: "Rotate left",
        icon: RotateCcw,
        keys: "Shift R",
        run: () => void rotatePhotos(rotatable, false, skippedVideos),
      },
    );
  }
  if (single) {
    commands.push({
      id: "rename-photo",
      takesFocus: true,
      label: "Rename",
      opens: true,
      icon: SquarePen,
      run: () => useFolderActionStore.getState().open("renameMedia", single.path, single.name),
    });
  }
  if (first) {
    commands.push({
      id: "copy",
      label:
        entries.length === 1
          ? copyLabel(first)
          : `Copy ${formatCount(entries.length, mediaNoun(entries))}`,
      icon: Copy,
      keys: "Ctrl C",
      run: () => copyPhotos(entries),
    });
  }
  commands.push({
    id: "duplicate",
    label: "Duplicate",
    icon: CopyPlus,
    keys: "Ctrl D",
    run: () => void duplicatePhotos(entries),
  });
  commands.push({
    id: "trash",
    label: "Move to Trash",
    icon: Trash2,
    keys: "Del",
    destructive: true,
    run: () => {
      // In the viewer, the viewer moves on to a neighbour.
      if (viewerPath) {
        usePaletteStore.getState().requestViewer({ kind: "trash", path: viewerPath });
      } else requestTrash(trashRequestFor(items, useUIStore.getState().selectedPaths));
    },
  });

  return {
    heading: viewerPath ? "Open photo" : "Selection",
    subject: single
      ? single.name
      : folders.length === 0
        ? formatCount(entries.length, "item")
        : entries.length === 0 && firstFolder && folders.length === 1
          ? firstFolder.name
          : describeTrashRequest({ photos: entries.map((entry) => entry.path), folders }),
    commands,
  };
}

async function addToSearch(folder: string) {
  try {
    await searchAddFolder(folder);
    refreshSearchStatus();
    useToastStore.getState().show({
      kind: "info",
      message: `Preparing ${toastName(basename(folder))} for search. Results appear as photos are ready.`,
    });
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  }
}

function folderGroup(folder: string, status: SearchStatus | undefined): CommandGroup {
  const ui = useUIStore.getState();
  const pinned = ui.pinnedFolders.includes(folder);
  const covered = status?.folders.some((entry) => isPathInside(folder, entry.path)) ?? true;
  const commands: Command[] = [
    {
      id: "search-folder",
      takesFocus: true,
      label: "Search in this folder",
      icon: Search,
      keys: "Ctrl F",
      run: () => {
        if (useSearchStore.getState().active) {
          useSearchStore.getState().enter(folder);
        } else void openSearch();
      },
    },
    {
      id: "new-folder",
      takesFocus: true,
      label: "New folder",
      opens: true,
      icon: FolderPlus,
      run: () => useFolderActionStore.getState().open("create", folder, basename(folder)),
    },
    {
      id: "paste",
      label: "Paste",
      icon: ClipboardPaste,
      keys: "Ctrl V",
      run: () => void pasteIntoFolder(folder),
    },
    {
      id: "rename-folder",
      takesFocus: true,
      label: "Rename folder",
      opens: true,
      icon: SquarePen,
      searchOnly: true,
      run: () => useFolderActionStore.getState().open("rename", folder, basename(folder)),
    },
    {
      id: "pin",
      label: pinned ? "Unpin folder" : "Pin folder",
      icon: pinned ? PinOff : Pin,
      run: () => useUIStore.getState().togglePinned(folder),
    },
    {
      id: "refresh",
      label: "Refresh",
      icon: RefreshCw,
      keys: "F5",
      run: () => {
        if (useUIStore.getState().viewMode === "allPhotos") useUIStore.getState().refreshTree();
        else void queryClient.invalidateQueries({ queryKey: ["folder", folder] });
      },
    },
  ];
  if (status && !covered) {
    commands.push({
      id: "add-to-search",
      label: "Add this folder to photo search",
      icon: Search,
      run: () => void addToSearch(folder),
    });
  }
  return { heading: "This folder", subject: basename(folder), commands };
}

function navigateGroup(onOpenFolderDialog: () => void): CommandGroup {
  const ui = useUIStore.getState();
  const commands: Command[] = [];
  if (ui.historyIndex > 0) {
    commands.push({
      id: "back",
      label: "Back",
      icon: ArrowLeft,
      keys: "Alt ←",
      run: () => useUIStore.getState().goBack(),
    });
  }
  if (ui.historyIndex >= 0 && ui.historyIndex < ui.history.length - 1) {
    commands.push({
      id: "forward",
      label: "Forward",
      icon: ArrowRight,
      keys: "Alt →",
      run: () => useUIStore.getState().goForward(),
    });
  }
  if (ui.currentFolder && parentPath(ui.currentFolder)) {
    commands.push({
      id: "up",
      label: "Go to parent folder",
      icon: ArrowUp,
      keys: "Alt ↑",
      run: () => useUIStore.getState().goUp(),
    });
  }
  commands.push({
    id: "open-folder",
    label: "Open folder",
    opens: true,
    icon: FolderOpen,
    keys: "Ctrl O",
    run: onOpenFolderDialog,
  });
  return { heading: "Navigate", commands };
}

function viewGroup(inViewer: boolean): CommandGroup {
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
      {
        id: "videos",
        label: ui.showVideos ? "Hide videos" : "Show videos",
        icon: Video,
        searchOnly: true,
        run: () => useUIStore.getState().setShowVideos(!ui.showVideos),
      },
    );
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

/** Everything that applies right now, grouped. */
export function commandGroups(context: CommandContext): CommandGroup[] {
  const { viewerPath, currentFolder } = useUIStore.getState();
  const inViewer = viewerPath !== null;
  return [
    photoGroup(context.items),
    !inViewer && currentFolder ? folderGroup(currentFolder, context.searchStatus) : null,
    !inViewer ? navigateGroup(context.onOpenFolderDialog) : null,
    viewGroup(inViewer),
  ].filter((group): group is CommandGroup => group !== null);
}
