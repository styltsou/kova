import { errorMessage, searchStatus } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { useToastStore } from "@/features/trash/toast-store";
import { useSearchStore } from "@/features/search/search-store";
import { isSearchReady, SEARCH_STATUS_KEY } from "@/features/search/use-search-status";
import { useUIStore } from "@/stores/ui-store";
import type { SearchStatus } from "@/types/search";

/**
 * Ctrl+F and the title bar's search button: open the search field over the current folder,
 * or the setup dialog when search is not set up yet.
 */
export async function openSearch(): Promise<void> {
  const folder = useUIStore.getState().currentFolder;
  if (!folder) return;
  let status: SearchStatus;
  try {
    status = await queryClient.fetchQuery({
      queryKey: SEARCH_STATUS_KEY,
      queryFn: searchStatus,
      staleTime: 1_000,
    });
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    return;
  }
  // The viewer or a folder change may have happened while status was read.
  const ui = useUIStore.getState();
  if (ui.viewerPath !== null || ui.currentFolder !== folder) return;
  if (isSearchReady(status)) useSearchStore.getState().enter(folder);
  else useSearchStore.getState().setSetupOpen(true);
}
