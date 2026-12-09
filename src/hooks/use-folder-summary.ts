import { useQueries, useQuery } from "@tanstack/react-query";
import { folderSummary } from "@/lib/bindings";
import { queryKeys } from "@/lib/query-keys";
import { useUIStore } from "@/stores/ui-store";

function folderSummaryQuery(path: string, showHidden: boolean) {
  return {
    queryKey: queryKeys.folderSummary(path, showHidden),
    queryFn: () => folderSummary(path, showHidden),
    staleTime: 30_000,
    retry: false,
    // Changes made outside Kova inside a subfolder reach no watcher; coming back to the window
    // refreshes the visible cards (only those older than `staleTime`). Cheap: a summary reads
    // one folder, and a folder without media at most a bounded handful below it.
    refetchOnWindowFocus: true,
  } as const;
}

/**
 * Photo and subfolder counts and preview files for one folder card. Only mounted (visible)
 * cards ask, so a huge parent folder never triggers a scan of every child. A failure just leaves
 * the card without counts or previews.
 */
export function useFolderSummary(path: string) {
  const showHidden = useUIStore((state) => state.showHidden);
  return useQuery(folderSummaryQuery(path, showHidden));
}

/**
 * The preview files of the given folder cards, read from the same queries the cards use (no
 * second request). Cards still loading contribute nothing until their summary arrives.
 */
export function useFolderPreviewPaths(folderPaths: string[]): string[] {
  const showHidden = useUIStore((state) => state.showHidden);
  return useQueries({
    queries: folderPaths.map((path) => folderSummaryQuery(path, showHidden)),
    combine: (results) =>
      results.flatMap((result) => result.data?.previews.map((preview) => preview.path) ?? []),
  });
}
