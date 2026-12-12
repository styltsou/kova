import { errorMessage, searchStatus } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { useToastStore } from "@/features/trash/toast-store";
import { useSearchStore } from "@/features/search/search-store";
import { SEARCH_STATUS_KEY } from "@/features/search/status-key";
import { useUIStore } from "@/stores/ui-store";
import type { SearchStatus } from "@/types/search";

/**
 * Ctrl+F and the title bar's search button: open the search field over the current folder. It
 * opens with or without AI Search, because colors search on their own; words typed before AI
 * Search is set up offer the setup dialog there (decided 2026-12-12, replacing the setup dialog on
 * the first Ctrl+F). The status is read first so the field knows what words can do.
 */
export async function openSearch(): Promise<void> {
  const folder = useUIStore.getState().currentFolder;
  if (!folder) return;
  try {
    await queryClient.fetchQuery<SearchStatus>({
      queryKey: SEARCH_STATUS_KEY,
      queryFn: searchStatus,
      staleTime: 1_000,
    });
  } catch (error) {
    // Colors still search; words will say what is wrong.
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  }
  // The viewer or a folder change may have happened while status was read.
  const ui = useUIStore.getState();
  if (ui.viewerPath !== null || ui.currentFolder !== folder) return;
  useSearchStore.getState().enter(folder);
}
