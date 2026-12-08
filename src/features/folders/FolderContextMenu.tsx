import type { ReactNode } from "react";
import { FolderPlus, FolderUp, SquarePen, Trash2 } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { flattenFolderNow } from "@/features/folders/actions";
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
  const open = useFolderActionStore((state) => state.open);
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
        <ContextMenuItem
          disabled={flattening}
          className={itemClass}
          onSelect={() => open("rename", entry.path, entry.name)}
        >
          <SquarePen />
          Rename…
        </ContextMenuItem>
        <ContextMenuItem
          disabled={flattening}
          className={itemClass}
          onSelect={() => void flattenFolderNow(entry.path, entry.name)}
        >
          <FolderUp />
          Flatten folder
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={flattening}
          variant="destructive"
          className="cursor-pointer rounded-sm"
          onSelect={() => open("trash", entry.path, entry.name)}
        >
          <Trash2 />
          Move to Trash…
        </ContextMenuItem>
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
