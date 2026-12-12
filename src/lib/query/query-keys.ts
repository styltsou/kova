import type { SortOptions } from "@/types/gallery";

export const queryKeys = {
  specialDirs: ["special-dirs"] as const,
  folder: (path: string | null, sort: SortOptions, showHidden: boolean) =>
    ["folder", path, sort.key, sort.direction, showHidden] as const,
  folderSummary: (path: string, showHidden: boolean) =>
    ["folder-summary", path, showHidden] as const,
  imageDetails: (path: string, modifiedAtMs: number) =>
    ["image-details", path, modifiedAtMs] as const,
  metadata: (path: string | null) => ["metadata", path] as const,
  palette: (path: string, modifiedAtMs: number) => ["palette", path, modifiedAtMs] as const,
};
