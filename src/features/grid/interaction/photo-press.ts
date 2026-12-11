import type { PointerEvent } from "react";
import { pressPhoto } from "@/features/drag/photo-drag";
import type { GalleryItem } from "@/features/grid/items";
import { thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry } from "@/types/gallery";

/** A plain photo press may start a drag; modifier presses keep the selection behavior. */
export function handlePhotoPress(
  event: PointerEvent<HTMLDivElement>,
  items: GalleryItem[],
  tileSize: number,
  stopHover: () => void,
) {
  if (event.button !== 0) {
    stopHover();
    return;
  }
  // A plain press on a photo may become a drag onto a folder. Touch drags scroll instead, and
  // Ctrl and Shift presses are for selecting.
  if (event.pointerType === "touch" || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const tile =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-gallery-index]")
      : null;
  const item = tile ? items[Number(tile.dataset.galleryIndex)] : undefined;
  if (!tile || item?.kind !== "image") return;

  const photo = (entry: FileEntry, element: HTMLElement | null) => ({
    entry,
    tile: element,
    // The image its tile already shows, so the ghost needs no new request.
    thumbnail:
      element?.querySelector("img")?.getAttribute("src") ??
      thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(tileSize)),
  });
  // Grabbing a selected photo takes every selected photo with it (folders stay).
  const selected = new Set(useUIStore.getState().selectedPaths);
  const grid = event.currentTarget;
  const others = selected.has(item.entry.path)
    ? items.flatMap((other, index) =>
        other.kind === "image" && other !== item && selected.has(other.entry.path)
          ? [photo(other.entry, grid.querySelector(`[data-gallery-index="${index}"]`))]
          : [],
      )
    : [];
  pressPhoto(event, { ...photo(item.entry, tile), tile, others });
}
