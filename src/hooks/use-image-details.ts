import { useQuery } from "@tanstack/react-query";
import { imageDetails } from "@/lib/bindings";
import { queryKeys } from "@/lib/query/query-keys";

/** Camera and exposure details, read only while the info panel is open. */
export function useImageDetails(path: string | undefined, modifiedAtMs: number, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.imageDetails(path ?? "", modifiedAtMs),
    queryFn: () => imageDetails(path ?? ""),
    enabled: enabled && path !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
