import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { GalleryItem } from "@/features/grid/items";
import { folderHasMedia, folderSummary } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";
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
  const showHidden = false;
  return useQuery(folderSummaryQuery(path, showHidden));
}

/**
 * Hiding empty cards checks all descendants in Rust, independently of the bounded preview
 * search. Pending, unreadable or incomplete checks leave the folder visible. The query key
 * shares the summary prefix so file actions invalidate both. No checks while empty cards show.
 */
export function useVisibleFolderItems(items: GalleryItem[]): GalleryItem[] {
  const showHidden = false;
  const showEmptyFolders = useUIStore((state) => state.showEmptyFolders);
  const folders = useMemo(
    () => (showEmptyFolders ? [] : items.filter((item) => item.kind === "folder")),
    [items, showEmptyFolders],
  );
  const empty = useQueries({
    queries: folders.map((item) => ({
      ...folderSummaryQuery(item.entry.path, showHidden),
      queryKey: [...queryKeys.folderSummary(item.entry.path, showHidden), "has-media"],
      queryFn: () => folderHasMedia(item.entry.path, showHidden),
    })),
    combine: (results) => results.map(({ data, isError }) => !isError && data === false),
  });
  return useMemo(() => {
    if (showEmptyFolders) return items;
    const hidden = new Set(
      folders.filter((_, index) => empty[index]).map((item) => item.entry.path),
    );
    return items.filter((item) => item.kind !== "folder" || !hidden.has(item.entry.path));
  }, [items, folders, empty, showEmptyFolders]);
}

/**
 * The preview files of the given folder cards, read from the same queries the cards use (no
 * second request). Cards still loading contribute nothing until their summary arrives.
 */
export function useFolderPreviewPaths(folderPaths: string[]): string[] {
  const showHidden = false;
  return useQueries({
    queries: folderPaths.map((path) => folderSummaryQuery(path, showHidden)),
    combine: (results) =>
      results.flatMap((result) => result.data?.previews.map((preview) => preview.path) ?? []),
  });
}
