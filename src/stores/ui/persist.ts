import { createJSONStorage, type PersistOptions } from "zustand/middleware";
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH, isViewerBackdrop } from "@/stores/ui/options";
import { INITIAL_UI_STATE, type UIState } from "@/stores/ui/state";

/** What survives a restart, and how saved settings from older versions are read back. */
export const persistOptions: PersistOptions<UIState, Partial<UIState>> = {
  name: "kova-ui",
  version: 6,
  storage: createJSONStorage(() => localStorage),
  partialize: (state) => ({
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth,
    theme: state.theme,
    thumbnailSize: state.thumbnailSize,
    sortKey: state.sortKey,
    sortDirection: state.sortDirection,
    viewMode: state.viewMode,
    treeSortKey: state.treeSortKey,
    treeSortDirection: state.treeSortDirection,
    groupByFolder: state.groupByFolder,
    layout: state.layout,
    currentFolder: state.restoreFolder,
    pinnedFolders: state.pinnedFolders,
    recentFolders: state.recentFolders,
    recentPhotos: state.recentPhotos,
    showVideos: state.showVideos,
    showEmptyFolders: state.showEmptyFolders,
    playVideosOnHover: state.playVideosOnHover,
    videoVolume: state.videoVolume,
    videoMuted: state.videoMuted,
    viewerBackdrop: state.viewerBackdrop,
    showThumbnailRail: state.showThumbnailRail,
  }),
  // Version 3 added the All photos settings, 4 the layout and 5 the video settings; everything
  // saved earlier is kept. Version 6 resets the video volume: version 5 could save a volume
  // the sound server restored rather than one the user chose (see VideoView).
  migrate: (persisted, version) => ({
    viewMode: INITIAL_UI_STATE.viewMode,
    treeSortKey: INITIAL_UI_STATE.treeSortKey,
    treeSortDirection: INITIAL_UI_STATE.treeSortDirection,
    groupByFolder: INITIAL_UI_STATE.groupByFolder,
    layout: INITIAL_UI_STATE.layout,
    showVideos: INITIAL_UI_STATE.showVideos,
    playVideosOnHover: INITIAL_UI_STATE.playVideosOnHover,
    videoVolume: INITIAL_UI_STATE.videoVolume,
    videoMuted: INITIAL_UI_STATE.videoMuted,
    ...(persisted as Partial<UIState>),
    ...(version < 6
      ? { videoVolume: INITIAL_UI_STATE.videoVolume, videoMuted: INITIAL_UI_STATE.videoMuted }
      : {}),
  }),
  merge: (persisted, current) => {
    const {
      showHidden: _obsolete,
      saveShortcut: _obsoleteSaveShortcut,
      ...saved
    } = (persisted ?? {}) as Partial<UIState> & {
      showHidden?: unknown;
      saveShortcut?: unknown;
    };
    return {
      ...current,
      ...saved,
      sidebarWidth: clampSidebarWidth(
        typeof saved?.sidebarWidth === "number" ? saved.sidebarWidth : DEFAULT_SIDEBAR_WIDTH,
      ),
      restoreFolder: saved?.currentFolder ?? null,
      viewerBackdrop: isViewerBackdrop(saved?.viewerBackdrop)
        ? saved.viewerBackdrop
        : INITIAL_UI_STATE.viewerBackdrop,
      showThumbnailRail:
        typeof saved?.showThumbnailRail === "boolean"
          ? saved.showThumbnailRail
          : INITIAL_UI_STATE.showThumbnailRail,
    };
  },
};
