import { createContext, Fragment, useContext, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Shortcut } from "@/components/ui/kbd";
import { Tip } from "@/components/ui/tooltip";
import { menuKeys, runMenuKey } from "@/components/shared/menu-keys";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { menuLabel, selectionActions, type SelectedItems } from "@/features/grid/item-actions";
import { GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";

/**
 * The grid's items, for tile menus to find what the selection holds. A getter, so tiles (which
 * are memoized) never re-render because the listing changed.
 */
export const GalleryItemsContext = createContext<() => GalleryItem[]>(() => []);

export const menuContentClass = cn(
  GLASS,
  "w-max min-w-48 whitespace-nowrap p-1.5 duration-150 ease-out motion-reduce:animate-none",
);
export const menuItemClass =
  "cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground focus:*:[svg]:text-foreground";

/**
 * A right-click on a tile outside the selection makes that tile the whole selection; on a tile
 * inside it, the selection stays. Either way the menu then acts on the selection, as file
 * managers do (decided 2026-12-10).
 */
function selectForMenu(path: string): void {
  const store = useUIStore.getState();
  if (!store.selectedPaths.includes(path)) store.selectOnly(path);
  store.setFocusedPath(path);
}

/** The selection's photos and folders, in grid order. */
function selectedItems(items: GalleryItem[], selectedPaths: string[]): SelectedItems {
  const selected = new Set(selectedPaths);
  const chosen: SelectedItems = { photos: [], folders: [] };
  for (const item of items) {
    if (!selected.has(itemPath(item))) continue;
    if (item.kind === "image") chosen.photos.push(item.entry);
    else chosen.folders.push({ path: item.entry.path, name: item.entry.name });
  }
  return chosen;
}

/** A photo's, video's or folder's context menu in the grid. */
export function TileContextMenu({
  path,
  children,
  tooltip,
}: {
  path: string;
  children: ReactNode;
  tooltip?: ReactNode;
}) {
  return (
    <ContextMenu>
      <Tip label={tooltip} side="top" followCursor>
        <ContextMenuTrigger asChild onContextMenu={() => selectForMenu(path)}>
          {children}
        </ContextMenuTrigger>
      </Tip>
      <ContextMenuContent className={menuContentClass} onKeyDown={runMenuKey}>
        <TileMenuItems />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Drawn only while the menu is open, so closed menus watch nothing. */
function TileMenuItems() {
  const items = useContext(GalleryItemsContext);
  const selectedPaths = useUIStore((state) => state.selectedPaths);
  const flattening = useFolderActionStore((state) => state.flatteningPaths);
  const actions = selectionActions(selectedItems(items(), selectedPaths), flattening);
  return actions.map((action) => (
    <Fragment key={action.id}>
      {action.divided ? <ContextMenuSeparator /> : null}
      <ContextMenuItem
        variant={action.destructive ? "destructive" : "default"}
        disabled={action.disabled}
        className={action.destructive ? "cursor-pointer rounded-sm" : menuItemClass}
        onSelect={action.run}
        data-menu-keys={action.keys ? menuKeys(action.keys) : undefined}
      >
        <action.icon />
        {menuLabel(action)}
        {action.keys ? (
          <Shortcut keys={action.keys} className="ml-auto pl-4" variant="plain" />
        ) : null}
      </ContextMenuItem>
    </Fragment>
  ));
}
