import { moveFiles } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { basename, formatCount, parentFolder, toastName } from "@/lib/format";
import { queryKeys } from "@/lib/query/query-keys";
import { failureFor, firstFailure, refreshListings } from "@/features/trash/actions/shared";
import { movedTo, undoLastAction } from "@/features/trash/actions/undo";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";
import {
  FOLDER_PREVIEW_LIMIT,
  isVideoKind,
  type FileEntry,
  type FolderSummary,
  type MoveOutcome,
} from "@/types/gallery";

/**
 * The card of the folder a photo is moving into shows it at once, before the move has run: it is
 * the newest arrival, so it goes to the front of the previews (see `FolderSummary`), and the count
 * goes up.
 * The refresh after the move replaces this with what Rust reads.
 */
function addToFolderCard(folder: string, entry: FileEntry) {
  const key = queryKeys.folderSummary(folder, false);
  void queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<FolderSummary>(key, (summary) => {
    if (!summary) return summary;
    const moved = { ...entry, path: `${folder}/${entry.name}` };
    const own = summary.previews.every((preview) => parentFolder(preview.path) === folder);
    const ownKind = own ? summary.previews[0] : undefined;
    const video = isVideoKind(entry.kind);
    let previews: FileEntry[];
    if (ownKind && isVideoKind(ownKind.kind) === video) {
      previews = [moved, ...summary.previews].slice(0, FOLDER_PREVIEW_LIMIT);
    } else if (ownKind && video) {
      // The folder has photos of its own; a video does not join them.
      previews = summary.previews;
    } else {
      previews = [moved];
    }
    return {
      ...summary,
      photoCount: summary.photoCount + (video ? 0 : 1),
      videoCount: summary.videoCount + (video ? 1 : 0),
      previews,
    };
  });
}

/**
 * Move photos into another folder and offer Undo for all of them as one action. They move in the
 * order given, so the last is the newest arrival. Resolves with the original paths that moved.
 */
export async function movePhotos(entries: FileEntry[], folder: string): Promise<string[]> {
  const toasts = useToastStore.getState();
  for (const entry of entries) addToFolderCard(folder, entry);
  const paths = entries.map((entry) => entry.path);

  let outcome: MoveOutcome;
  try {
    outcome = await moveFiles(paths, folder);
  } catch (error) {
    outcome = { moved: [], failed: failureFor(paths, error) };
  }

  const moved = outcome.moved.map((entry) => entry.path);
  const undo = moved.length > 0 ? { actionLabel: "Undo", action: () => void undoLastAction() } : {};
  if (moved.length > 0) {
    useUndoStore.getState().push(outcome.moved.map((entry) => entry.token));
    useSearchStore.getState().removePaths(moved);
    useUIStore
      .getState()
      .movePhotoPaths(outcome.moved.map((entry) => ({ from: entry.path, to: entry.newPath })));
    for (const entry of outcome.moved) movedTo.set(entry.token, entry.newPath);
  }

  if (outcome.failed.length > 0) {
    const done = moved.length > 0 ? `${formatCount(moved.length, "photo")} moved. ` : "";
    const lead =
      entries.length === 1
        ? "Couldn't move."
        : `${done}${formatCount(outcome.failed.length, "photo")} couldn't be moved.`;
    toasts.show({ kind: "error", message: `${lead} ${firstFailure(outcome.failed)}`, ...undo });
  } else {
    const what =
      entries.length === 1 ? toastName(entries[0]?.name ?? "") : formatCount(moved.length, "photo");
    toasts.show({
      kind: "info",
      message: `Moved ${what} to ${toastName(basename(folder))}`,
      ...undo,
    });
  }

  await refreshListings();
  return moved;
}
