import { useToastStore } from "@/features/trash/toast-store";
import { copyMediaFile, errorMessage } from "@/lib/bindings";
import { toastName } from "@/lib/format";
import type { FileEntry } from "@/types/gallery";

/** Put the file on the clipboard and say so. */
export function copyPhoto(entry: FileEntry): void {
  const { show } = useToastStore.getState();
  void copyMediaFile(entry.path)
    .then(() => show({ kind: "info", message: `Copied “${toastName(entry.name)}”` }))
    .catch((error: unknown) =>
      show({ kind: "error", message: `Couldn't copy. ${errorMessage(error)}` }),
    );
}
