import { Copy, FolderUp, SquarePen, Trash2, type LucideIcon } from "lucide-react";
import { flattenFolderNow } from "@/features/folders/actions";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { copyPhoto } from "@/features/grid/copy-photo";
import { trashPhotos } from "@/features/trash/actions";
import type { FileEntry } from "@/types/gallery";

/**
 * What a folder or photo offers on its own: the grid's context menus and the palette's item
 * popover (Alt+Enter) draw the same list.
 */
export interface ItemAction {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Asks for more in a dialog before doing anything (menus add "…"). */
  opens?: boolean;
  destructive?: boolean;
  /** Set apart from the actions before it by a divider. */
  divided?: boolean;
  disabled?: boolean;
  run: () => void;
}

export function photoActions(entry: FileEntry): ItemAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      icon: SquarePen,
      opens: true,
      run: () => useFolderActionStore.getState().open("renameMedia", entry.path, entry.name),
    },
    { id: "copy", label: "Copy", icon: Copy, run: () => copyPhoto(entry) },
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      destructive: true,
      divided: true,
      run: () => void trashPhotos([entry.path]),
    },
  ];
}

/** `flattening`: the folder is being flattened, so nothing else may touch it yet. */
export function folderActions(
  folder: { path: string; name: string },
  flattening: boolean,
): ItemAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      icon: SquarePen,
      opens: true,
      disabled: flattening,
      run: () => useFolderActionStore.getState().open("rename", folder.path, folder.name),
    },
    {
      id: "flatten",
      label: "Flatten folder",
      icon: FolderUp,
      disabled: flattening,
      run: () => void flattenFolderNow(folder.path, folder.name),
    },
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      opens: true,
      destructive: true,
      divided: true,
      disabled: flattening,
      run: () => useFolderActionStore.getState().open("trash", folder.path, folder.name),
    },
  ];
}

/** A menu's label: one that opens a dialog ends in "…". */
export const menuLabel = (action: ItemAction) => `${action.label}${action.opens ? "…" : ""}`;
