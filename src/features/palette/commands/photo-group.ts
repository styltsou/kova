import { Copy, CopyPlus, Pencil, RotateCcw, RotateCw, SquarePen, Trash2 } from "lucide-react";
import { duplicatePhotos } from "@/features/grid/actions/copy-actions";
import { copyPhotos, mediaNoun } from "@/features/grid/actions/copy-photo";
import { copyLabel } from "@/features/grid/actions/item-actions";
import type { GalleryItem } from "@/features/grid/items";
import { usePaletteStore } from "@/features/palette/palette-store";
import type { Command, CommandGroup } from "@/features/palette/commands/types";
import { rotatePhotos } from "@/features/trash/actions/rotate";
import {
  describeTrashRequest,
  requestTrash,
  trashRequestFor,
} from "@/features/trash/actions/trash";
import { TRASH_CONFIRM_THRESHOLD } from "@/features/trash/trash-confirm-store";
import { formatCount } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry } from "@/types/gallery";

const editable = (entry: FileEntry) => !isVideoKind(entry.kind) && entry.kind !== "gif";

/**
 * The open photo, or the selection. Photo commands need photos; Move to Trash also takes the
 * selected folders, so a folder-only selection still gets the group (with only that command).
 */
export function photoGroup(items: GalleryItem[]): CommandGroup | null {
  const { viewerPath, selectedPaths } = useUIStore.getState();
  const chosen = new Set(viewerPath ? [viewerPath] : selectedPaths);
  const entries = items.flatMap((item) =>
    item.kind === "image" && chosen.has(item.entry.path) ? [item.entry] : [],
  );
  const folders = viewerPath ? [] : trashRequestFor(items, selectedPaths).folders;
  const [first] = entries;
  const [firstFolder] = folders;
  if (!first && !firstFolder) return null;

  const single = entries.length === 1 && folders.length === 0 ? (first ?? null) : null;
  const rotatable = entries.filter(editable).map((entry) => entry.path);
  const skippedVideos = entries.filter((entry) => isVideoKind(entry.kind)).length;
  const commands: Command[] = [];

  if (single && editable(single)) {
    commands.push({
      id: "edit",
      takesFocus: true,
      label: "Edit photo",
      icon: Pencil,
      keys: "E",
      run: () => {
        useUIStore.getState().openViewer(single.path);
        usePaletteStore.getState().requestViewer({ kind: "edit", path: single.path });
      },
    });
  }
  if (rotatable.length > 0) {
    commands.push(
      {
        id: "rotate-right",
        label: "Rotate right",
        icon: RotateCw,
        keys: "R",
        run: () => void rotatePhotos(rotatable, true, skippedVideos),
      },
      {
        id: "rotate-left",
        label: "Rotate left",
        icon: RotateCcw,
        keys: "Shift R",
        run: () => void rotatePhotos(rotatable, false, skippedVideos),
      },
    );
  }
  if (single) {
    commands.push({
      id: "rename-photo",
      label: "Rename",
      icon: SquarePen,
      step: {
        kind: "folder",
        request: { kind: "renameMedia", path: single.path, name: single.name },
      },
    });
  }
  if (first) {
    commands.push({
      id: "copy",
      label:
        entries.length === 1
          ? copyLabel(first)
          : `Copy ${formatCount(entries.length, mediaNoun(entries))}`,
      icon: Copy,
      keys: "Ctrl C",
      run: () => copyPhotos(entries),
    });
  }
  commands.push({
    id: "duplicate",
    label: "Duplicate",
    icon: CopyPlus,
    keys: "Ctrl D",
    run: () => void duplicatePhotos(entries),
  });
  commands.push({
    id: "trash",
    label: "Move to Trash",
    icon: Trash2,
    keys: "Del",
    destructive: true,
    step:
      !viewerPath && (folders.length > 0 || entries.length >= TRASH_CONFIRM_THRESHOLD)
        ? { kind: "trash", request: { photos: entries.map((entry) => entry.path), folders } }
        : undefined,
    run: () => {
      // In the viewer, the viewer moves on to a neighbour.
      if (viewerPath) {
        usePaletteStore.getState().requestViewer({ kind: "trash", path: viewerPath });
      } else requestTrash(trashRequestFor(items, useUIStore.getState().selectedPaths));
    },
  });

  return {
    heading: viewerPath ? "Open photo" : "Selection",
    subject: single
      ? single.name
      : folders.length === 0
        ? formatCount(entries.length, "item")
        : entries.length === 0 && firstFolder && folders.length === 1
          ? firstFolder.name
          : describeTrashRequest({ photos: entries.map((entry) => entry.path), folders }),
    commands,
  };
}
