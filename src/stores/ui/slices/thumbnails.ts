import { steppedThumbnailSize } from "@/features/grid/layout/layout";
import {
  clampThumbnailSize,
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  THUMBNAIL_STEP,
} from "@/stores/ui/options";
import type { Actions, UISet, UIThumbnails } from "@/stores/ui/state";

/** The tiles' size, and the zoom that changes it. */
export function thumbnailsSlice(set: UISet): Actions<UIThumbnails> {
  return {
    setThumbnailSize: (size) => set({ thumbnailSize: clampThumbnailSize(size) }),
    scaleThumbnailSize: (factor) =>
      set((state) => ({
        thumbnailSize: clampThumbnailSize(Math.round(state.thumbnailSize * factor)),
      })),
    resetThumbnailSize: () => set({ thumbnailSize: DEFAULT_THUMBNAIL_SIZE }),
    setGridWidth: (gridWidth) => set({ gridWidth }),
    stepGridZoom: (direction) =>
      set((state) => {
        if (state.gridWidth <= 0) {
          // No grid measured (nothing open yet): a plain size step.
          return {
            thumbnailSize: clampThumbnailSize(state.thumbnailSize + direction * THUMBNAIL_STEP),
          };
        }
        const next = steppedThumbnailSize(
          state.gridWidth,
          state.thumbnailSize,
          direction,
          MIN_THUMBNAIL_SIZE,
          MAX_THUMBNAIL_SIZE,
        );
        return next === null ? state : { thumbnailSize: next };
      }),
  };
}
