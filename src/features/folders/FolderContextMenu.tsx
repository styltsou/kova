import { Fragment } from "react";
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
import { MenuCheckShortcut } from "@/components/shared/menu-check-shortcut";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { folderActions, menuLabel } from "@/features/grid/item-actions";
import { pasteIntoFolder } from "@/features/grid/copy-actions";
import { setFlatView, setMasonry } from "@/features/grid/view-options";
import { clipboardMedia } from "@/lib/bindings";
import { menuKeys, runMenuKey } from "@/components/shared/menu-keys";
import { GLASS } from "@/lib/glass";
import { basename } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { FolderEntry } from "@/types/gallery";

const contentClass = cn(
  GLASS,
  "w-max min-w-48 whitespace-nowrap p-1.5 duration-150 ease-out motion-reduce:animate-none",
);
const itemClass =
  "cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground focus:*:[svg]:text-foreground";

export function FolderContextMenu({
  entry,
  children,
}: {
  entry: FolderEntry;
  children: ReactNode;
}) {
  const flattening = useFolderActionStore((state) => state.flatteningPaths.includes(entry.path));
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={() => useUIStore.getState().setFocusedPath(entry.path)}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={contentClass} onKeyDown={runMenuKey}>
        {folderActions(entry, flattening).map((action) => (
          <Fragment key={action.id}>
            {action.divided ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              variant={action.destructive ? "destructive" : "default"}
              disabled={action.disabled}
              className={action.destructive ? "cursor-pointer rounded-sm" : itemClass}
              onSelect={action.run}
              data-menu-keys={
                action.keys ? menuKeys(action.keys, ...(action.alsoKeys ?? [])) : undefined
              }
            >
              <action.icon />
              {menuLabel(action)}
              {action.keys ? (
                <Shortcut keys={action.keys} className="ml-auto pl-4" variant="plain" />
              ) : null}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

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
          if (event.target instanceof Element && event.target.closest("[data-gallery-index]"))
            event.preventDefault();
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={contentClass} onKeyDown={runMenuKey}>
        <ContextMenuItem
          className={itemClass}
          onSelect={() => {
            if (path) open("create", path, basename(path));
          }}
          data-menu-keys={menuKeys("N")}
        >
          <FolderPlus />
          New folder…
          <Shortcut keys="N" className="ml-auto pl-4" variant="plain" />
        </ContextMenuItem>
        {/* The same view choices as the main menu, to hand where the photos are. */}
        <ContextMenuSeparator />
        <ContextMenuCheckboxItem
          className={itemClass}
          indicator="none"
          checked={layout === "masonry"}
          onCheckedChange={setMasonry}
          data-menu-keys={menuKeys("2")}
        >
          <LayoutDashboard />
          Masonry layout
          <MenuCheckShortcut checked={layout === "masonry"} keys="2" />
        </ContextMenuCheckboxItem>
        <ContextMenuCheckboxItem
          className={itemClass}
          indicator="start"
          checked={viewMode === "allPhotos"}
          onCheckedChange={setFlatView}
          data-menu-keys={menuKeys("1")}
        >
          Flat view
          <Shortcut keys="1" className="ml-auto pl-4" variant="plain" />
        </ContextMenuCheckboxItem>
        <ContextMenuCheckboxItem
          className={itemClass}
          indicator="start"
          checked={showEmptyFolders}
          onCheckedChange={setShowEmptyFolders}
        >
          Show empty folders
        </ContextMenuCheckboxItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          className={itemClass}
          disabled={!canPaste}
          data-menu-keys={menuKeys("V")}
          onSelect={() => {
            if (path) void pasteIntoFolder(path);
          }}
        >
          <ClipboardPaste />
          Paste
          <Shortcut keys="V" className="ml-auto pl-4" variant="plain" />
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
