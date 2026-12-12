import { useQuery } from "@tanstack/react-query";
import { mediaPalette } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";

/** A photo's or video's color palette, read only while the info panel is open. */
export function useColorPalette(path: string | undefined, modifiedAtMs: number, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.palette(path ?? "", modifiedAtMs),
    queryFn: () => mediaPalette(path ?? ""),
    enabled: enabled && path !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
