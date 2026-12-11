import { useState, type ReactNode } from "react";
import { ClipboardPaste, FolderPlus, LayoutDashboard } from "lucide-react";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Shortcut } from "@/components/ui/kbd";
import { MenuCheckShortcut } from "@/components/shared/menus/menu-check-shortcut";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { menuContentClass, menuItemClass } from "@/components/shared/menus/menu-styles";
import { pasteIntoFolder } from "@/features/grid/actions/copy-actions";
import { setFlatView, setMasonry } from "@/features/grid/view-options";
import { clipboardMedia } from "@/lib/bindings";
import { menuKeys, runMenuKey } from "@/components/shared/menus/menu-keys";
import { basename } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";

/** Only empty gallery space: tile actions belong to their own context menus. */
export function GalleryFolderMenu({
  path,
  children,
}: {
  path: string | null;
  children: ReactNode;
}) {
  const open = useFolderActionStore((state) => state.open);
  const viewMode = useUIStore((state) => state.viewMode);
  const layout = useUIStore((state) => state.layout);
  const showEmptyFolders = useUIStore((state) => state.showEmptyFolders);
  const setShowEmptyFolders = useUIStore((state) => state.setShowEmptyFolders);
  // Whether the clipboard holds photos or videos, checked each time the menu opens.
  const [canPaste, setCanPaste] = useState(false);
  return (
    <ContextMenu
      onOpenChange={(opened) => {
        if (!opened) return;
        setCanPaste(false);
        clipboardMedia().then(
          (files) => setCanPaste(files.length > 0),
          () => setCanPaste(false),
        );
      }}
    >
      <ContextMenuTrigger
        asChild
        disabled={!path}
        onContextMenu={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-gallery-index]")) {
            event.preventDefault();
            return;
          }
          // Empty space: the menu is about the folder, so the selection goes, as in file managers.
          if (path) useUIStore.getState().clearSelection();
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={menuContentClass} onKeyDown={runMenuKey}>
        <ContextMenuItem
          className={menuItemClass}
          onSelect={() => {
            if (path) open("create", path, basename(path));
          }}
        >
          <FolderPlus />
          New folder…
        </ContextMenuItem>
        {/* The same view choices as the main menu, to hand where the photos are. */}
        <ContextMenuSeparator />
        <ContextMenuCheckboxItem
          className={menuItemClass}
          indicator="none"
          checked={layout === "masonry"}
          onCheckedChange={setMasonry}
          data-menu-keys={menuKeys("Ctrl 2")}
        >
          <LayoutDashboard />
          Masonry layout
          <MenuCheckShortcut checked={layout === "masonry"} keys="Ctrl 2" />
        </ContextMenuCheckboxItem>
        <ContextMenuCheckboxItem
          className={menuItemClass}
          indicator="start"
          checked={viewMode === "allPhotos"}
          onCheckedChange={setFlatView}
          data-menu-keys={menuKeys("Ctrl 1")}
        >
          Flat view
          <Shortcut keys="Ctrl 1" className="ml-auto pl-4" variant="plain" />
        </ContextMenuCheckboxItem>
        <ContextMenuCheckboxItem
          className={menuItemClass}
          indicator="start"
          checked={showEmptyFolders}
          onCheckedChange={setShowEmptyFolders}
        >
          Show empty folders
        </ContextMenuCheckboxItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          className={menuItemClass}
          disabled={!canPaste}
          data-menu-keys={menuKeys("Ctrl V")}
          onSelect={() => {
            if (path) void pasteIntoFolder(path);
          }}
        >
          <ClipboardPaste />
          Paste
          <Shortcut keys="Ctrl V" className="ml-auto pl-4" variant="plain" />
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
