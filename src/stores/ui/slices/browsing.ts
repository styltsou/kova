import { defaultDirection } from "@/lib/sort";
import type { Actions, UIBrowsing, UISet } from "@/stores/ui/state";

/** What the grid shows and how it is ordered. */
export function browsingSlice(set: UISet): Actions<UIBrowsing> {
  return {
    setShowVideos: (showVideos) => set({ showVideos }),
    setShowEmptyFolders: (showEmptyFolders) => set({ showEmptyFolders }),
    setPlayVideosOnHover: (playVideosOnHover) => set({ playVideosOnHover }),
    setVideoVolume: (volume) =>
      set({ videoVolume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1 }),
    setVideoMuted: (videoMuted) => set({ videoMuted }),
    setVideoResume: (videoResume) => set({ videoResume }),
    setSortKey: (sortKey) =>
      set((state) => ({
        sortKey,
        sortDirection: state.sortKey === sortKey ? state.sortDirection : defaultDirection(sortKey),
      })),
    toggleSortDirection: () =>
      set((state) => ({
        sortDirection: state.sortDirection === "asc" ? "desc" : "asc",
      })),
    // The two views show different items, so a selection never carries across.
    setViewMode: (viewMode) =>
      set((state) =>
        state.viewMode === viewMode
          ? state
          : {
              viewMode,
              restoreScroll: true,
              selectedPaths: [],
              anchorPath: null,
              focusedPath: null,
            },
      ),
    setTreeSortKey: (treeSortKey) =>
      set((state) => ({
        treeSortKey,
        treeSortDirection:
          state.treeSortKey === treeSortKey
            ? state.treeSortDirection
            : defaultDirection(treeSortKey),
      })),
    toggleTreeSortDirection: () =>
      set((state) => ({
        treeSortDirection: state.treeSortDirection === "asc" ? "desc" : "asc",
      })),
    setGroupByFolder: (groupByFolder) => set({ groupByFolder }),
    setLayout: (layout) => set({ layout }),
    refreshTree: () => set((state) => ({ treeRefresh: state.treeRefresh + 1 })),
  };
}
