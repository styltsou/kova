import { useCallback, useEffect, useRef, useState } from "react";
import { useEditStore } from "@/features/edit/edit-store";
import { usePaletteStore } from "@/features/palette/palette-store";
import { rotatePhotos } from "@/features/trash/actions/rotate";
import { trashPhotos } from "@/features/trash/actions/trash";
import { useToastStore } from "@/features/trash/toast-store";
import type { Size } from "@/features/viewer/transform";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry, type ImageMeta } from "@/types/gallery";

const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

export function useViewerActions({
  path,
  entry,
  images,
  index,
  meta,
  natural,
  resetFit,
  editing,
}: {
  path: string;
  entry: FileEntry | undefined;
  images: FileEntry[];
  index: number;
  meta: ImageMeta | undefined;
  natural: Size | null;
  resetFit: () => void;
  editing: boolean;
}) {
  const openViewer = useUIStore((state) => state.openViewer);
  const closeViewer = useUIStore((state) => state.closeViewer);
  // If the file vanishes while it is being edited there is nothing left to save.
  useEffect(() => {
    if (editing && !entry) useEditStore.getState().cancel();
  }, [editing, entry]);

  // After Save as copy the viewer moves to the copy, once the refreshed listing contains it.
  // Stepping elsewhere in the meantime wins.
  const [savedCopy, setSavedCopy] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (!savedCopy) return;
    if (path === savedCopy.from && !images.some((image) => image.path === savedCopy.to)) return;
    setSavedCopy(null);
    if (path === savedCopy.from) openViewer(savedCopy.to);
  }, [savedCopy, path, images, openViewer]);

  // Editing needs the upright size: the metadata's if it has loaded, else the decoded image's.
  const startEditing = useCallback(() => {
    if (!entry) return;
    if (isVideoKind(entry.kind)) {
      useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
      return;
    }
    if (entry.kind === "gif") {
      useToastStore.getState().show({ kind: "info", message: "GIF images can't be edited yet" });
      return;
    }
    const size = meta ? { width: meta.width, height: meta.height } : natural;
    if (!size) return;
    resetFit();
    useEditStore.getState().begin({
      path: entry.path,
      modifiedAtMs: entry.modifiedAtMs,
      width: size.width,
      height: size.height,
    });
  }, [entry, meta, natural, resetFit]);

  // Quick rotate: the same safe replace as a normal edit, undoable with Ctrl+Z.
  const rotateCurrent = useCallback(
    (clockwise: boolean) => {
      if (!entry) return;
      if (isVideoKind(entry.kind)) {
        useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
        return;
      }
      if (entry.kind === "gif") {
        useToastStore.getState().show({ kind: "info", message: "GIF images can't be edited yet" });
        return;
      }
      void rotatePhotos([entry.path], clockwise);
    },
    [entry],
  );

  // Move the current photo to the Trash and carry on with a neighbour (next, else previous),
  // or return to the grid when it was the last one. If the move fails the photo comes back.
  const trashCurrent = useCallback(async () => {
    if (!entry) return;
    const neighbour = images[index + 1] ?? images[index - 1];
    if (neighbour) openViewer(neighbour.path);
    else closeViewer();

    const outcome = await trashPhotos([entry.path]);
    if (outcome.trashed.length === 0) openViewer(entry.path);
  }, [closeViewer, entry, images, index, openViewer]);

  // Recent photos get where this visit started and where it ended, not every photo stepped past.
  const visited = useRef<FileEntry | null>(null);
  useEffect(() => {
    if (!entry) return;
    if (!visited.current) useUIStore.getState().recordPhotoOpened(entry);
    visited.current = entry;
  }, [entry]);
  useEffect(
    () => () => {
      if (visited.current) useUIStore.getState().recordPhotoOpened(visited.current);
    },
    [],
  );

  // The command palette asks the viewer to edit or trash the open photo. Editing waits for its size.
  const command = usePaletteStore((state) => state.viewerCommand);
  const sized = meta !== undefined || natural !== null;
  useEffect(() => {
    if (!command || command.path !== entry?.path) return;
    if (command.kind === "edit" && !sized) return;
    usePaletteStore.getState().requestViewer(null);
    if (command.kind === "edit") startEditing();
    else void trashCurrent();
  }, [command, entry?.path, sized, startEditing, trashCurrent]);

  const step = useCallback(
    (delta: number) => {
      const next = images[index + delta];
      if (next) openViewer(next.path);
    },
    [images, index, openViewer],
  );
  return { startEditing, rotateCurrent, trashCurrent, step, setSavedCopy };
}
