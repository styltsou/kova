import type { GalleryItem } from "@/features/grid/items";
import type { ImageMeta, SortDirection, SortKey, SortOptions } from "@/types/gallery";

export interface SortOption {
  value: SortKey;
  label: string;
  description: string;
}

export const SORT_OPTIONS: SortOption[] = [
  { value: "name", label: "Name", description: "A–Z" },
  { value: "dateTaken", label: "Date taken", description: "Newest first" },
  { value: "modified", label: "Date modified", description: "Newest first" },
  { value: "size", label: "File size", description: "Largest first" },
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareNatural(left: string, right: string): number {
  return collator.compare(left, right) || left.localeCompare(right);
}

function imageSortValue(
  item: GalleryItem,
  key: SortKey,
  metadata?: ReadonlyMap<string, ImageMeta>,
) {
  if (item.kind !== "image") return 0;
  switch (key) {
    case "dateTaken": {
      const taken = metadata?.get(item.entry.path)?.dateTakenMs;
      return taken ?? item.entry.modifiedAtMs;
    }
    case "modified":
      return item.entry.modifiedAtMs;
    case "size":
      return item.entry.size;
    case "name":
    default:
      return 0;
  }
}

/**
 * Folders stay alphabetical above the photos. Photos follow the selected key, using
 * date-taken when metadata has it and modification time as the fallback.
 */
export function sortGalleryItems(
  items: GalleryItem[],
  sort: SortOptions,
  metadata?: ReadonlyMap<string, ImageMeta>,
): GalleryItem[] {
  const direction = sort.direction === "asc" ? 1 : -1;
  const folders = items
    .filter((item) => item.kind === "folder")
    .sort((left, right) => compareNatural(left.entry.name, right.entry.name));
  const images = items.filter((item) => item.kind === "image");

  if (sort.key === "name") {
    images.sort((left, right) => direction * compareNatural(left.entry.name, right.entry.name));
  } else {
    images.sort((left, right) => {
      const delta =
        imageSortValue(left, sort.key, metadata) - imageSortValue(right, sort.key, metadata);
      return delta !== 0 ? direction * delta : compareNatural(left.entry.name, right.entry.name);
    });
  }

  return [...folders, ...images];
}

export function getSortOption(key: SortKey): SortOption {
  return SORT_OPTIONS.find((option) => option.value === key) ?? SORT_OPTIONS[0];
}

export function defaultDirection(key: SortKey): SortDirection {
  return key === "name" ? "asc" : "desc";
}
