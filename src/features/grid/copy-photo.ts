import { useToastStore } from "@/features/trash/toast-store";
import { copyMediaFiles, errorMessage } from "@/lib/bindings";
import { formatCount, toastName } from "@/lib/format";
import { isVideoKind, type FileEntry } from "@/types/gallery";

/** "image", "video", or "file" when there are both, for labels and toasts. */
export function mediaNoun(entries: FileEntry[]): string {
  const videos = entries.filter((entry) => isVideoKind(entry.kind)).length;
  return videos === 0 ? "image" : videos === entries.length ? "video" : "file";
}

/** Put the files on the clipboard and say so. */
export function copyPhotos(entries: FileEntry[]): void {
  const [first] = entries;
  if (!first) return;
  const { show } = useToastStore.getState();
  void copyMediaFiles(entries.map((entry) => entry.path))
    .then(() =>
      show({
        kind: "info",
        message:
          entries.length === 1
            ? `Copied “${toastName(first.name)}”`
            : `Copied ${formatCount(entries.length, mediaNoun(entries))}`,
      }),
    )
    .catch((error: unknown) =>
      show({ kind: "error", message: `Couldn't copy. ${errorMessage(error)}` }),
    );
}
