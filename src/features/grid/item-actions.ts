import {
  Copy,
  CopyPlus,
  FolderSearch,
  FolderUp,
  Link,
  SquarePen,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { flattenFolderNow } from "@/features/folders/actions";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { duplicatePhotos } from "@/features/grid/copy-actions";
import { copyPhoto } from "@/features/grid/copy-photo";
import { trashPhotos } from "@/features/trash/actions";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, reveal } from "@/lib/bindings";
import { isVideoKind, type FileEntry } from "@/types/gallery";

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
  /** The key that runs it while its menu is open, shown beside it (alone or with Ctrl). */
  keys?: string;
  /** Other keys that run it there, not shown (F2, Delete). */
  alsoKeys?: string[];
  run: () => void;
}

/** Show the file or folder in the system file manager; say so if that fails. */
function showInFiles(path: string): void {
  reveal(path).catch((error: unknown) => {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  });
}

/** Put the full path on the clipboard as text and say so. */
function copyPath(path: string): void {
  const { show } = useToastStore.getState();
  navigator.clipboard.writeText(path).then(
    () => show({ kind: "info", message: "Copied path" }),
    () => show({ kind: "error", message: "Couldn't copy the path." }),
  );
}

/** "Copy image" or "Copy video". */
export const copyLabel = (entry: FileEntry) =>
  isVideoKind(entry.kind) ? "Copy video" : "Copy image";

/** The two actions every file and folder has, after its own. */
const pathActions = (path: string): ItemAction[] => [
  { id: "copy-path", label: "Copy path", icon: Link, keys: "P", run: () => copyPath(path) },
  {
    id: "show-in-files",
    label: "Show in Files",
    icon: FolderSearch,
    keys: "S",
    run: () => showInFiles(path),
  },
];

export function photoActions(entry: FileEntry): ItemAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      icon: SquarePen,
      opens: true,
      keys: "R",
      alsoKeys: ["F2"],
      run: () => useFolderActionStore.getState().open("renameMedia", entry.path, entry.name),
    },
    {
      id: "copy",
      // The file itself goes on the clipboard, so a video pastes into a file manager like a photo.
      label: copyLabel(entry),
      icon: Copy,
      keys: "C",
      run: () => copyPhoto(entry),
    },
    {
      id: "duplicate",
      label: "Duplicate",
      icon: CopyPlus,
      keys: "D",
      run: () => void duplicatePhotos([entry]),
    },
    ...pathActions(entry.path),
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      destructive: true,
      divided: true,
      keys: "T",
      alsoKeys: ["Delete"],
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
      keys: "R",
      alsoKeys: ["F2"],
      run: () => useFolderActionStore.getState().open("rename", folder.path, folder.name),
    },
    {
      id: "flatten",
      label: "Flatten folder",
      icon: FolderUp,
      keys: "F",
      disabled: flattening,
      run: () => void flattenFolderNow(folder.path, folder.name),
    },
    ...pathActions(folder.path),
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      opens: true,
      destructive: true,
      divided: true,
      disabled: flattening,
      keys: "T",
      alsoKeys: ["Delete"],
      run: () => useFolderActionStore.getState().open("trash", folder.path, folder.name),
    },
  ];
}

/** A menu's label: one that opens a dialog ends in "…". */
export const menuLabel = (action: ItemAction) => `${action.label}${action.opens ? "…" : ""}`;
