import {
  FolderOpen,
  FolderPlus,
  Info,
  Keyboard,
  LayoutDashboard,
  Menu,
  Settings,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Shortcut } from "@/components/ui/kbd";
import { menuKeys, runMenuKey } from "@/components/shared/menus/menu-keys";
import { MenuCheckShortcut } from "@/components/shared/menus/menu-check-shortcut";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { iconButton } from "@/components/shared/title-bar-button";
import { setFlatView, setMasonry } from "@/features/grid/view-options";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { steppedThumbnailSize } from "@/features/grid/layout/layout";
import { basename } from "@/lib/format";
import {
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  useUIStore,
} from "@/stores/ui-store";

/** The app menu: folder, layout, zoom and app actions. */
export function MainMenu({
  currentFolder,
  viewerPath,
  onOpenFolder,
}: {
  currentFolder: string | null;
  viewerPath: string | null;
  onOpenFolder: () => void;
}) {
  const viewMode = useUIStore((state) => state.viewMode);
  const layout = useUIStore((state) => state.layout);
  const showEmptyFolders = useUIStore((state) => state.showEmptyFolders);
  const setShowEmptyFolders = useUIStore((state) => state.setShowEmptyFolders);
  const setSettingsOpen = useUIStore((state) => state.setSettingsOpen);
  const setAboutOpen = useUIStore((state) => state.setAboutOpen);
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const resetThumbnailSize = useUIStore((state) => state.resetThumbnailSize);
  const stepGridZoom = useUIStore((state) => state.stepGridZoom);
  const gridWidth = useUIStore((state) => state.gridWidth);
  // A zoom step is one column; it is unavailable when no column count is left in that direction.
  const canZoom = (direction: 1 | -1) =>
    gridWidth > 0
      ? steppedThumbnailSize(
          gridWidth,
          thumbnailSize,
          direction,
          MIN_THUMBNAIL_SIZE,
          MAX_THUMBNAIL_SIZE,
        ) !== null
      : direction === 1
        ? thumbnailSize < MAX_THUMBNAIL_SIZE
        : thumbnailSize > MIN_THUMBNAIL_SIZE;
  const canZoomIn = canZoom(1);
  const canZoomOut = canZoom(-1);
  const zoomPercent = Math.round((thumbnailSize / DEFAULT_THUMBNAIL_SIZE) * 100);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Main menu" className={iconButton}>
          <Menu />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max min-w-64 whitespace-nowrap"
        onKeyDown={runMenuKey}
      >
        <DropdownMenuItem onSelect={onOpenFolder} data-menu-keys={menuKeys("Ctrl O")}>
          <FolderOpen />
          Open folder…
          <Shortcut keys="Ctrl O" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!currentFolder || viewerPath !== null}
          onSelect={() => {
            if (currentFolder)
              useFolderActionStore
                .getState()
                .open("create", currentFolder, basename(currentFolder));
          }}
        >
          <FolderPlus />
          New folder…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          indicator="none"
          checked={layout === "masonry"}
          onCheckedChange={setMasonry}
          data-menu-keys={menuKeys("Ctrl 2")}
        >
          <LayoutDashboard />
          Masonry layout
          <MenuCheckShortcut checked={layout === "masonry"} keys="Ctrl 2" />
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          indicator="start"
          checked={viewMode === "allPhotos"}
          disabled={viewerPath !== null}
          onCheckedChange={setFlatView}
          data-menu-keys={menuKeys("Ctrl 1")}
        >
          Flat view
          <Shortcut keys="Ctrl 1" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          indicator="start"
          checked={showEmptyFolders}
          onCheckedChange={setShowEmptyFolders}
        >
          Show empty folders
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center">
          Grid zoom
          <span className="ml-auto tabular-nums" aria-label="Current grid zoom">
            {zoomPercent}%
          </span>
        </DropdownMenuLabel>
        <DropdownMenuItem
          disabled={!canZoomIn}
          data-menu-keys={menuKeys("Ctrl +")}
          onSelect={(event) => {
            event.preventDefault();
            stepGridZoom(1);
          }}
        >
          <ZoomIn />
          Zoom in
          <Shortcut keys="Ctrl +" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!canZoomOut}
          data-menu-keys={menuKeys("Ctrl −")}
          onSelect={(event) => {
            event.preventDefault();
            stepGridZoom(-1);
          }}
        >
          <ZoomOut />
          Zoom out
          <Shortcut keys="Ctrl −" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={thumbnailSize === DEFAULT_THUMBNAIL_SIZE}
          data-menu-keys={menuKeys("Ctrl 0")}
          onSelect={(event) => {
            event.preventDefault();
            resetThumbnailSize();
          }}
        >
          <span className="size-4" aria-hidden="true" />
          Reset zoom
          <Shortcut keys="Ctrl 0" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => setSettingsOpen(true)}
          data-menu-keys={menuKeys("Ctrl ,")}
        >
          <Settings />
          Settings…
          <Shortcut keys="Ctrl ," className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => setShortcutsOpen(true)}
          data-menu-keys={menuKeys("Ctrl /")}
        >
          <Keyboard />
          Keyboard shortcuts
          <Shortcut keys="Ctrl /" className="ml-auto pl-4" variant="plain" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setAboutOpen(true)}>
          <Info />
          About Kova
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
