import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";

/**
 * Turn Flat view (every photo under the folder, the `allPhotos` view mode) on or off. It ends any
 * search first, as every navigation does, and drops the selection of results that were on show.
 * Used by the main menu and the gallery's context menu.
 */
export function setFlatView(on: boolean): void {
  const ui = useUIStore.getState();
  if (ui.viewerPath !== null) return;
  const showingResults = resultsShown(useSearchStore.getState());
  useSearchStore.getState().leave();
  if (showingResults) ui.clearSelection();
  ui.setViewMode(on ? "allPhotos" : "folders");
}

/** Use the masonry layout, or the grid. */
export function setMasonry(on: boolean): void {
  useUIStore.getState().setLayout(on ? "masonry" : "grid");
}
