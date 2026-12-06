import { useQueries, useQuery } from "@tanstack/react-query";
import { folderSummary } from "@/lib/bindings";
import { queryKeys } from "@/lib/query-keys";

function folderSummaryQuery(path: string) {
  return {
    queryKey: queryKeys.folderSummary(path),
    queryFn: () => folderSummary(path),
    staleTime: 30_000,
    retry: false,
  } as const;
}

/**
 * Photo and subfolder counts and preview files for one folder card. Only mounted (visible)
 * cards ask, so a huge parent folder never triggers a scan of every child. A failure just leaves
 * the card without counts or previews.
 */
export function useFolderSummary(path: string) {
  return useQuery(folderSummaryQuery(path));
}

/**
 * The preview files of the given folder cards, read from the same queries the cards use (no
 * second request). Cards still loading contribute nothing until their summary arrives.
 */
export function useFolderPreviewPaths(folderPaths: string[]): string[] {
  return useQueries({
    queries: folderPaths.map(folderSummaryQuery),
    combine: (results) =>
      results.flatMap((result) => result.data?.previews.map((preview) => preview.path) ?? []),
  });
}
