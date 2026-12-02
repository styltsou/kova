import { useQuery } from "@tanstack/react-query";
import { folderSummary } from "@/lib/bindings";
import { queryKeys } from "@/lib/query-keys";

/**
 * Photo and subfolder counts for one folder card. Only mounted (visible) cards ask, so a huge
 * parent folder never triggers a scan of every child. A failure just leaves the card without
 * counts.
 */
export function useFolderSummary(path: string) {
  return useQuery({
    queryKey: queryKeys.folderSummary(path),
    queryFn: () => folderSummary(path),
    staleTime: 30_000,
    retry: false,
  });
}
