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
import { trashPhotos } from "@/features/trash/actions";
import { useToastStore } from "@/features/trash/toast-store";
import { copyMediaFile, errorMessage } from "@/lib/bindings";
import { GLASS } from "@/lib/glass";
import { toastName } from "@/lib/format";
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
          onSelect={() => {
            void copyMediaFile(entry.path)
              .then(() =>
                useToastStore
                  .getState()
                  .show({ kind: "info", message: `Copied “${toastName(entry.name)}”` }),
              )
              .catch((error: unknown) =>
                useToastStore
                  .getState()
                  .show({ kind: "error", message: `Couldn't copy. ${errorMessage(error)}` }),
              );
          }}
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
