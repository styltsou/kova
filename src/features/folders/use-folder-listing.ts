import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { listFolder, specialDirs } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";
import { isTauri } from "@/lib/tauri/tauri";
import type { ApiError, FolderErrorEvent, FolderListing, SortOptions } from "@/types/gallery";

export function useSpecialDirs() {
  return useQuery({
    queryKey: queryKeys.specialDirs,
    queryFn: specialDirs,
    staleTime: 5 * 60_000,
  });
}

/**
 * Read the active folder and keep it live.
 *
 * The Rust watcher emits a complete, already-sorted listing; this hook replaces the
 * cached listing in place so sorting never happens twice. While a sort change is in
 * flight the previous listing stays visible, but a folder change shows a fresh load.
 */
export function useFolderListing(path: string | null, sort: SortOptions, showHidden: boolean) {
  const queryClient = useQueryClient();
  const [watchError, setWatchError] = useState<ApiError | null>(null);
  const canonicalPath = path;
  const { key: sortKey, direction: sortDirection } = sort;

  const query = useQuery({
    queryKey: queryKeys.folder(path, sort, showHidden),
    queryFn: () => listFolder(path as string, sort, showHidden),
    enabled: path !== null,
    // Keep the current tiles visible while a sort re-queries, but never show another
    // folder's contents under the new folder's title.
    placeholderData: (previous) => (previous && previous.path === path ? previous : undefined),
    staleTime: 10_000,
  });

  useEffect(() => {
    setWatchError(null);
  }, [canonicalPath]);

  useEffect(() => {
    if (!canonicalPath || !isTauri()) return;

    let cancelled = false;
    let unlisten: Array<() => void> = [];

    void (async () => {
      const [changed, failed] = await Promise.all([
        listen<FolderListing>("folder-changed", (event) => {
          if (event.payload.path !== canonicalPath) return;
          setWatchError(null);
          queryClient.setQueryData<FolderListing>(
            queryKeys.folder(canonicalPath, { key: sortKey, direction: sortDirection }, showHidden),
            event.payload,
          );
          void queryClient.invalidateQueries({
            queryKey: queryKeys.metadata(canonicalPath),
          });
        }),
        listen<FolderErrorEvent>("folder-error", (event) => {
          if (event.payload.path !== canonicalPath) return;
          // The folder itself can't be read (deleted, moved, or no permission): what is on
          // screen is stale. Re-read it so the gallery can show its error state with a way out,
          // instead of old tiles and a quiet warning.
          if (
            event.payload.error.code === "notFound" ||
            event.payload.error.code === "permissionDenied"
          ) {
            void queryClient.invalidateQueries({
              queryKey: queryKeys.folder(
                canonicalPath,
                { key: sortKey, direction: sortDirection },
                showHidden,
              ),
            });
            return;
          }
          setWatchError(event.payload.error);
        }),
      ]);

      if (cancelled) {
        changed();
        failed();
      } else {
        unlisten = [changed, failed];
      }
    })();

    return () => {
      cancelled = true;
      for (const stop of unlisten) stop();
    };
  }, [canonicalPath, sortKey, sortDirection, showHidden, queryClient]);

  return { ...query, watchError };
}
