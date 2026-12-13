import { FolderPlus, Sparkles } from "lucide-react";
import { useSearchStore } from "@/features/search/search-store";
import { refreshSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, toastName } from "@/lib/format";

/** Words typed without AI Search: said beside the field, with a way to set it up. Colors in the
 * field still search. */
export function NeedsSetup() {
  return (
    <span className="flex items-center gap-1.5">
      Set up AI Search to search by words
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => useSearchStore.getState().setSetupOpen(true)}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-kova-accent-text transition-colors hover:bg-foreground/[0.07]"
      >
        <Sparkles className="size-3" aria-hidden="true" />
        Set up AI Search
      </button>
    </span>
  );
}

/** A folder no searchable folder covers: said beside the field, with a way to add it. */
export function NotSearchable({ folder }: { folder: string | null }) {
  const add = async () => {
    if (!folder) return;
    try {
      await searchAddFolder(folder);
      refreshSearchStatus();
      useToastStore.getState().show({
        kind: "info",
        message: `Preparing ${toastName(basename(folder))} for search. Results appear as photos are ready.`,
      });
      useSearchStore.getState().refresh();
    } catch (error) {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    }
  };
  return (
    <span className="flex items-center gap-1.5">
      This folder isn't searchable yet
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void add()}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-kova-accent-text transition-colors hover:bg-foreground/[0.07]"
      >
        <FolderPlus className="size-3" aria-hidden="true" />
        Add this folder to AI Search
      </button>
    </span>
  );
}
