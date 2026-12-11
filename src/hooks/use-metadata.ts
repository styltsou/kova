import { useQuery } from "@tanstack/react-query";
import { loadMetadata } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";
import type { ImageMeta } from "@/types/gallery";

export type MetadataMap = Map<string, ImageMeta>;

/**
 * Module-level, so React Query keeps its result: an inline `select` runs again on every render and
 * hands back a new map, which re-sorts the folder and re-lays-out the whole grid each time.
 */
function toMetadataMap(items: ImageMeta[]): MetadataMap {
  return new Map(items.map((item) => [item.path, item]));
}

/**
 * Dimensions and date-taken load after the listing, so name sorting never waits on EXIF.
 * A metadata failure is non-fatal: tiles still show with names and file sizes.
 */
export function useMetadata(folderPath: string | null, imagePaths: string[]) {
  return useQuery({
    queryKey: queryKeys.metadata(folderPath),
    queryFn: () => loadMetadata(imagePaths),
    enabled: folderPath !== null && imagePaths.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    select: toMetadataMap,
  });
}
