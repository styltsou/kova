import { errorMessage } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import type { FileFailure } from "@/types/gallery";

/**
 * Everything that changes files on disk goes through `features/trash/actions`: trash, move, quick
 * rotate, and saving an edit. Each reports clearly and, when it can be undone, pushes the tokens
 * Rust issued onto the undo stack. Nothing there deletes permanently.
 */

/** Shown when R or E reaches a video, in the grid and the viewer. */
export const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

export function refreshListings(): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["folder"] }),
    queryClient.invalidateQueries({ queryKey: ["folder-summary"] }),
    queryClient.invalidateQueries({ queryKey: ["image-details"] }),
  ]);
}

export function firstFailure(failed: FileFailure[]): string {
  return failed[0]?.error.message ?? "Something went wrong.";
}

export function failureFor(paths: string[], error: unknown): FileFailure[] {
  return paths.map((path) => ({ path, error: { code: "internal", message: errorMessage(error) } }));
}
