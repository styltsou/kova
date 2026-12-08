import type { ReactNode } from "react";
import { Copy, SquarePen, Trash2 } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { copyPhoto } from "@/features/grid/copy-photo";
import { trashPhotos } from "@/features/trash/actions";
import { GLASS } from "@/lib/glass";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry } from "@/types/gallery";

export function ImageContextMenu({ entry, children }: { entry: FileEntry; children: ReactNode }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={() => useUIStore.getState().setFocusedPath(entry.path)}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className={`${GLASS} w-48 p-1.5 duration-150 ease-out motion-reduce:animate-none`}
      >
        <ContextMenuItem
          className="cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground"
          onSelect={() =>
            useFolderActionStore.getState().open("renameMedia", entry.path, entry.name)
          }
        >
          <SquarePen />
          Rename…
        </ContextMenuItem>
        <ContextMenuItem
          className="cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground"
          onSelect={() => copyPhoto(entry)}
        >
          <Copy />
          Copy
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          className="cursor-pointer rounded-sm"
          onSelect={() => void trashPhotos([entry.path])}
        >
          <Trash2 />
          Move to Trash
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
