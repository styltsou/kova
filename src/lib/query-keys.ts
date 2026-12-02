import type { SortOptions } from "@/types/gallery";

export const queryKeys = {
  specialDirs: ["special-dirs"] as const,
  folder: (path: string | null, sort: SortOptions) =>
    ["folder", path, sort.key, sort.direction] as const,
  folderSummary: (path: string) => ["folder-summary", path] as const,
  imageDetails: (path: string, modifiedAtMs: number) =>
    ["image-details", path, modifiedAtMs] as const,
  metadata: (path: string | null) => ["metadata", path] as const,
};
