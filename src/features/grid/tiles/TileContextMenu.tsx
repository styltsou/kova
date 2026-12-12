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
import { menuKeys, runMenuKey } from "@/components/shared/menus/menu-keys";
import { menuContentClass, menuItemClass } from "@/components/shared/menus/menu-styles";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import {
  menuLabel,
  selectionActions,
  type SelectedItems,
} from "@/features/grid/actions/item-actions";
import { useUIStore } from "@/stores/ui-store";

/**
 * The grid's items, for tile menus to find their target. A getter, so tiles (which
 * are memoized) never re-render because the listing changed.
 */
export const GalleryItemsContext = createContext<() => GalleryItem[]>(() => []);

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
        <ContextMenuTrigger
          asChild
          onContextMenu={() => useUIStore.getState().setFocusedPath(path)}
        >
          {children}
        </ContextMenuTrigger>
      </Tip>
      <ContextMenuContent className={menuContentClass} onKeyDown={runMenuKey}>
        <TileMenuItems path={path} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Drawn only while the menu is open, so closed menus watch nothing. */
function TileMenuItems({ path }: { path: string }) {
  const items = useContext(GalleryItemsContext);
  const flattening = useFolderActionStore((state) => state.flatteningPaths);
  // Tile menus always belong to this tile, independently of multiselection.
  const actions = selectionActions(selectedItems(items(), [path]), flattening);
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
