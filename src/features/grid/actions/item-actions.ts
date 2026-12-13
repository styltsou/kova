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
import type { ActionStep } from "@/features/palette/action-step";
import { duplicatePhotos } from "@/features/grid/actions/copy-actions";
import { copyPhotos, mediaNoun } from "@/features/grid/actions/copy-photo";
import { describeTrashRequest, requestTrash, trashPhotos } from "@/features/trash/actions/trash";
import { TRASH_CONFIRM_THRESHOLD } from "@/features/trash/trash-confirm-store";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, reveal } from "@/lib/bindings";
import { formatCount } from "@/lib/format";
import { isVideoKind, type FileEntry } from "@/types/gallery";

/**
 * What a folder or photo offers on its own: the grid's context menus and the palette's item
 * popover (Alt+Enter) draw the same list. A selection of several items gets
 * {@link selectionActions} instead.
 */
export interface ItemAction {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Asks for more in a dialog before doing anything (menus add "…"). */
  opens?: boolean;
  /** The palette collects this in place; context menus still use `run`. */
  step?: ActionStep;
  destructive?: boolean;
  /** Set apart from the actions before it by a divider. */
  divided?: boolean;
  disabled?: boolean;
  /** Its shortcut, the same one the grid answers to ("Ctrl C"), shown beside it in menus. */
  keys?: string;
  run: () => void;
}

/** Show the files or folders in the system file manager; say so if that fails. */
function showInFiles(paths: string[]): void {
  reveal(...paths).catch((error: unknown) => {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  });
}

/** Put the full paths on the clipboard as text, one per line, and say so. */
function copyPaths(paths: string[]): void {
  const { show } = useToastStore.getState();
  const one = paths.length === 1;
  navigator.clipboard.writeText(paths.join("\n")).then(
    () => show({ kind: "info", message: one ? "Copied path" : `Copied ${paths.length} paths` }),
    () =>
      show({
        kind: "error",
        message: one ? "Couldn't copy the path." : "Couldn't copy the paths.",
      }),
  );
}

/** "Copy image" or "Copy video". */
export const copyLabel = (entry: FileEntry) =>
  isVideoKind(entry.kind) ? "Copy video" : "Copy image";

/** The two actions every file and folder has, after its own. */
const pathActions = (paths: string[]): ItemAction[] => [
  {
    id: "copy-path",
    label: paths.length === 1 ? "Copy path" : `Copy ${paths.length} paths`,
    icon: Link,
    run: () => copyPaths(paths),
  },
  {
    id: "show-in-files",
    label: "Show in Files",
    icon: FolderSearch,
    run: () => showInFiles(paths),
  },
];

export function photoActions(entry: FileEntry): ItemAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      icon: SquarePen,
      opens: true,
      keys: "F2",
      step: {
        kind: "folder",
        request: { kind: "renameMedia", path: entry.path, name: entry.name },
      },
      run: () => useFolderActionStore.getState().open("renameMedia", entry.path, entry.name),
    },
    {
      id: "copy",
      // The file itself goes on the clipboard, so a video pastes into a file manager like a photo.
      label: copyLabel(entry),
      icon: Copy,
      keys: "Ctrl C",
      run: () => copyPhotos([entry]),
    },
    {
      id: "duplicate",
      label: "Duplicate",
      icon: CopyPlus,
      keys: "Ctrl D",
      run: () => void duplicatePhotos([entry]),
    },
    ...pathActions([entry.path]),
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      destructive: true,
      divided: true,
      keys: "Del",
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
      keys: "F2",
      step: { kind: "folder", request: { kind: "rename", ...folder } },
      run: () => useFolderActionStore.getState().open("rename", folder.path, folder.name),
    },
    {
      id: "flatten",
      label: "Flatten folder",
      icon: FolderUp,
      disabled: flattening,
      run: () => void flattenFolderNow(folder.path, folder.name),
    },
    ...pathActions([folder.path]),
    {
      id: "trash",
      label: "Move to Trash",
      icon: Trash2,
      opens: true,
      destructive: true,
      divided: true,
      disabled: flattening,
      keys: "Del",
      step: { kind: "folder", request: { kind: "trash", ...folder } },
      run: () => useFolderActionStore.getState().open("trash", folder.path, folder.name),
    },
  ];
}

/** A selection's photos and videos, and its folders, in grid order. */
export interface SelectedItems {
  photos: FileEntry[];
  folders: { path: string; name: string }[];
}

/**
 * What a tile's context menu offers: the selection it belongs to (a right-click selects the tile
 * first when it is not selected). One item gets its own list; several get the actions that make
 * sense for all of them at once, and Rename is greyed out. `flattening` lists folders being
 * flattened, which nothing else may touch yet.
 */
export function selectionActions(
  { photos, folders }: SelectedItems,
  flattening: readonly string[],
): ItemAction[] {
  const [photo] = photos;
  const [folder] = folders;
  if (photo && photos.length === 1 && folders.length === 0) return photoActions(photo);
  if (folder && folders.length === 1 && photos.length === 0) {
    return folderActions(folder, flattening.includes(folder.path));
  }

  const busy = folders.some((entry) => flattening.includes(entry.path));
  const trash = { photos: photos.map((entry) => entry.path), folders };
  const media: ItemAction[] =
    photos.length === 0
      ? []
      : [
          {
            id: "copy",
            label: `Copy ${formatCount(photos.length, mediaNoun(photos))}`,
            icon: Copy,
            keys: "Ctrl C",
            run: () => copyPhotos(photos),
          },
          {
            // Folders in the selection are left alone, as Ctrl+D leaves them.
            id: "duplicate",
            label: `Duplicate ${formatCount(photos.length, mediaNoun(photos))}`,
            icon: CopyPlus,
            keys: "Ctrl D",
            run: () => void duplicatePhotos(photos),
          },
        ];
  return [
    // One name at a time: greyed out for several.
    {
      id: "rename",
      label: "Rename",
      icon: SquarePen,
      opens: true,
      disabled: true,
      keys: "F2",
      run: () => undefined,
    },
    ...media,
    ...pathActions([...trash.photos, ...folders.map((entry) => entry.path)]),
    {
      id: "trash",
      label: `Move ${describeTrashRequest(trash)} to Trash`,
      icon: Trash2,
      // Folders, or many photos, ask first (see requestTrash).
      opens: folders.length > 0 || photos.length >= TRASH_CONFIRM_THRESHOLD,
      destructive: true,
      divided: true,
      disabled: busy,
      keys: "Del",
      step:
        folders.length > 0 || photos.length >= TRASH_CONFIRM_THRESHOLD
          ? { kind: "trash", request: trash }
          : undefined,
      run: () => requestTrash(trash),
    },
  ];
}

/** A menu's label: one that opens a dialog ends in "…". */
export const menuLabel = (action: ItemAction) => `${action.label}${action.opens ? "…" : ""}`;
