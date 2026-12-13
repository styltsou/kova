import { formatCount } from "@/lib/format";
import type { Ranked } from "@/features/search/scoped-search";
import type { FileEntry } from "@/types/gallery";
import { MAX_PHOTOS } from "@/features/palette/constants";

export interface PhotoSection {
  id: string;
  heading: string;
  photos: FileEntry[];
}

/**
 * The Search tab's photos. With nothing typed: recent photos. Typed: the shared ranking (see
 * `rankAnswer`) as one list.
 */
export function photoSections({
  typed,
  recent,
  ranked,
  waiting,
  note,
}: {
  typed: boolean;
  recent: FileEntry[];
  ranked: Ranked | null;
  waiting: number;
  /** The list's heading, when the search has something to say about what it covered (colors). */
  note?: string;
}): PhotoSection[] {
  if (!typed) {
    return recent.length > 0
      ? [{ id: "recent", heading: "Recent photos", photos: recent.slice(0, MAX_PHOTOS) }]
      : [];
  }
  const photos = ranked?.photos ?? [];
  if (photos.length === 0) return [];
  // One list (decided 2026-12-09), without a heading; only a note while photos are still being
  // prepared.
  const heading =
    note ?? (waiting > 0 ? `${formatCount(waiting, "photo")} still being prepared` : "");
  return [{ id: "photos", heading, photos }];
}
