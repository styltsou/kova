import { useQuery } from "@tanstack/react-query";
import { photoPalette } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";

/** A photo's color palette, read only while the info panel is open. */
export function useColorPalette(path: string | undefined, modifiedAtMs: number, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.palette(path ?? "", modifiedAtMs),
    queryFn: () => photoPalette(path ?? ""),
    enabled: enabled && path !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
