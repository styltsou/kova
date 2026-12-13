import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistOptions } from "@/stores/ui/persist";
import { appearanceSlice } from "@/stores/ui/slices/appearance";
import { browsingSlice } from "@/stores/ui/slices/browsing";
import { librarySlice } from "@/stores/ui/slices/library";
import { navigationSlice } from "@/stores/ui/slices/navigation";
import { selectionSlice } from "@/stores/ui/slices/selection";
import { thumbnailsSlice } from "@/stores/ui/slices/thumbnails";
import { viewerSlice } from "@/stores/ui/slices/viewer";
import { INITIAL_UI_STATE, type UIState } from "@/stores/ui/state";

// The store's public surface: its parts live under `stores/ui/`, but everything imports here.
export {
  clampSidebarWidth,
  clampThumbnailSize,
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_THUMBNAIL_SIZE,
  MAX_SIDEBAR_WIDTH,
  MAX_THUMBNAIL_SIZE,
  MIN_SIDEBAR_WIDTH,
  MIN_THUMBNAIL_SIZE,
  THUMBNAIL_STEP,
} from "@/stores/ui/options";
export type { GridLayoutMode, ViewerBackdrop, ViewMode } from "@/stores/ui/options";
export { INITIAL_UI_STATE } from "@/stores/ui/state";
export type { UIState } from "@/stores/ui/state";

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      ...INITIAL_UI_STATE,
      ...appearanceSlice(set),
      ...thumbnailsSlice(set),
      ...browsingSlice(set),
      ...navigationSlice(set),
      ...librarySlice(set),
      ...selectionSlice(set),
      ...viewerSlice(set, get),
    }),
    persistOptions,
  ),
);
