import { Fragment, type ReactNode } from "react";
import { FolderPlus } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { folderActions, menuLabel } from "@/features/grid/item-actions";
import { GLASS } from "@/lib/glass";
import { basename } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { FolderEntry } from "@/types/gallery";

const contentClass = cn(GLASS, "w-48 p-1.5 duration-150 ease-out motion-reduce:animate-none");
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
      <ContextMenuContent className={contentClass}>
        {folderActions(entry, flattening).map((action) => (
          <Fragment key={action.id}>
            {action.divided ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              variant={action.destructive ? "destructive" : "default"}
              disabled={action.disabled}
              className={action.destructive ? "cursor-pointer rounded-sm" : itemClass}
              onSelect={action.run}
            >
              <action.icon />
              {menuLabel(action)}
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
  return (
    <ContextMenu>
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
      <ContextMenuContent className={contentClass}>
        <ContextMenuItem
          className={itemClass}
          onSelect={() => {
            if (path) open("create", path, basename(path));
          }}
        >
          <FolderPlus />
          New folder…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
