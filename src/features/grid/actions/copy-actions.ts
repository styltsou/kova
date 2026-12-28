import { useSearchStore } from "@/features/search/search-store";
import { refreshListings } from "@/features/trash/actions/shared";
import { undoLastAction } from "@/features/trash/actions/undo";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { mediaNoun } from "@/lib/features";
import { copyFiles, errorMessage, pasteFiles } from "@/lib/bindings";
import { basename, formatCount, parentFolder, toastName } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { CopyOutcome, FileEntry, FileFailure } from "@/types/gallery";

/**
 * Duplicate and paste: copies of photos and videos made by Rust, never overwriting anything. A
 * copy keeps its name in another folder when that is free, and otherwise (or in place) becomes
 * "name copy", "name copy 2" and so on. Everything copied is one undo step, which moves the
 * copies to the Trash.
 */

/** Who is copying, for the toast: "Duplicated beach.jpg", "Pasted 3 photos". */
type Verb = "Duplicated" | "Pasted";

function failure(failed: FileFailure[]): string {
  return failed[0]?.error.message ?? "Something went wrong.";
}

function failedOutcome(paths: string[], error: unknown): CopyOutcome {
  const message = errorMessage(error);
  return {
    copied: [],
    failed: paths.map((path) => ({ path, error: { code: "internal", message } })),
    skipped: 0,
  };
}

/** Report copies as one undo step; only Duplicate selects the resulting files. */
async function finish(verb: Verb, outcome: CopyOutcome, asked: number): Promise<void> {
  const toasts = useToastStore.getState();
  const { copied, failed, skipped } = outcome;

  if (copied.length > 0) {
    useUndoStore.getState().push(
      copied.map((entry) => entry.token),
      copied.length === 1
        ? "Removed the copy"
        : `Removed ${formatCount(copied.length, "copy", "copies")}`,
    );
    useSearchStore.getState().markOutdated();
  }

  const undo =
    copied.length > 0 ? { actionLabel: "Undo", action: () => void undoLastAction() } : {};
  if (copied.length === 0 && failed.length === 0) {
    toasts.show({
      kind: "info",
      message:
        skipped > 0 ? `Nothing to paste: no ${mediaNoun("or")} were copied` : "Nothing to paste",
    });
    return;
  }
  if (failed.length > 0) {
    const done = copied.length > 0 ? `${verb} ${formatCount(copied.length, "photo")}. ` : "";
    const lead =
      asked === 1
        ? "Couldn't copy."
        : `${done}${formatCount(failed.length, "photo")} couldn't be copied.`;
    toasts.show({ kind: "error", message: `${lead} ${failure(failed)}`, ...undo });
  } else {
    const first = copied[0];
    const what =
      copied.length === 1 && first
        ? toastName(basename(first.newPath))
        : formatCount(copied.length, "photo");
    const extra =
      skipped > 0
        ? `. Skipped ${skipped} that ${skipped === 1 ? "isn't" : "aren't"} supported`
        : "";
    toasts.show({ kind: "info", message: `${verb} ${what}${extra}`, ...undo });
  }

  await refreshListings();
  // The new copies are selected, those that show in the folder on screen.
  const ui = useUIStore.getState();
  const shown = copied
    .map((entry) => entry.newPath)
    .filter((path) => ui.viewMode === "allPhotos" || parentFolder(path) === ui.currentFolder);
  if (shown.length > 0) {
    if (ui.viewMode === "allPhotos") ui.refreshTree();
    if (verb === "Duplicated") ui.selectAll(shown);
  }
}

/** Copy photos next to themselves: each into its own folder, as one undo step. */
export async function duplicatePhotos(entries: FileEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const byFolder = new Map<string, string[]>();
  for (const entry of entries) {
    const folder = parentFolder(entry.path);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), entry.path]);
  }
  const outcome: CopyOutcome = { copied: [], failed: [], skipped: 0 };
  for (const [folder, paths] of byFolder) {
    let part: CopyOutcome;
    try {
      part = await copyFiles(paths, folder);
    } catch (error) {
      part = failedOutcome(paths, error);
    }
    outcome.copied.push(...part.copied);
    outcome.failed.push(...part.failed);
  }
  await finish("Duplicated", outcome, entries.length);
}

/** Paste the clipboard's photos and videos into `folder`. */
export async function pasteIntoFolder(folder: string): Promise<void> {
  let outcome: CopyOutcome;
  try {
    outcome = await pasteFiles(folder);
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    return;
  }
  await finish("Pasted", outcome, outcome.copied.length + outcome.failed.length);
}
