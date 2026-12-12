import { create } from "zustand";
import { steppedThumbnailSize } from "@/features/grid/layout/layout";
import { createJSONStorage, persist } from "zustand/middleware";
import { parentPath, basename } from "@/lib/format";
import { defaultDirection } from "@/lib/sort";
import type { FileEntry, SortDirection, SortKey, ThemeMode } from "@/types/gallery";

export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 400;
export const DEFAULT_SIDEBAR_WIDTH = 224;

export function clampSidebarWidth(width: number): number {
  return Number.isFinite(width)
    ? Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)))
    : DEFAULT_SIDEBAR_WIDTH;
}

export const MIN_THUMBNAIL_SIZE = 96;
export const MAX_THUMBNAIL_SIZE = 400;
export const THUMBNAIL_STEP = 24;
export const DEFAULT_THUMBNAIL_SIZE = 180;

// Retain more than the sidebar displays so hidden folders do not displace visible ones.
const MAX_RECENT_FOLDERS = 30;
const MAX_HISTORY = 50;

export type ViewMode = "folders" | "allPhotos";
export type GridLayoutMode = "grid" | "masonry";
/** What fills the viewer around the photo: the app canvas, or a blurred copy of the photo. */
export type ViewerBackdrop = "plain" | "blur";

function isViewerBackdrop(value: unknown): value is ViewerBackdrop {
  return value === "plain" || value === "blur";
}

export interface UIState {
  sidebarCollapsed: boolean;
  /** A collapsed sidebar is previewed open under the pointer. Transient: never persisted. */
  sidebarPeek: boolean;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  setSidebarPeek: (peek: boolean) => void;
  theme: ThemeMode;
  thumbnailSize: number;
  sortKey: SortKey;
  sortDirection: SortDirection;
  viewMode: ViewMode;
  /** All photos keeps its own sort, so changing it never disturbs Folders view. */
  treeSortKey: SortKey;
  treeSortDirection: SortDirection;
  groupByFolder: boolean;
  layout: GridLayoutMode;
  /** Bumped to ask All photos to search again. Transient. */
  treeRefresh: number;
  currentFolder: string | null;
  /** Folder to restore on startup, excluding temporary external photo launches. */
  restoreFolder: string | null;
  history: string[];
  historyIndex: number;
  /**
   * The next folder shown returns to where it was left (Back, Forward, Up, switching views)
   * instead of starting at the top. Transient: never persisted.
   */
  restoreScroll: boolean;
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
  /** Path of the image open in the viewer. Transient: never persisted. */
  viewerPath: string | null;
  /** Pointer opening and its tile preview, when loaded. Never persisted. */
  viewerPreview: { src: string | null; modifiedAtMs: number } | null;
  /** A photo to open in the viewer as soon as its folder's listing has loaded. Transient. */
  pendingOpenPath: string | null;
  /** The Settings dialog is open. Transient: never persisted. */
  settingsOpen: boolean;
  /** The About dialog is open. Transient: never persisted. */
  aboutOpen: boolean;
  /** The keyboard shortcuts dialog is open. Transient: never persisted. */
  shortcutsOpen: boolean;
  viewerBackdrop: ViewerBackdrop;
  setViewerBackdrop: (backdrop: ViewerBackdrop) => void;
  showThumbnailRail: boolean;
  setShowThumbnailRail: (show: boolean) => void;
  pinnedFolders: string[];
  recentFolders: string[];
  /** Photos opened in the viewer, newest first: where each visit started and where it ended. */
  recentPhotos: FileEntry[];
  /** Show videos in folders and All photos. */
  showVideos: boolean;
  /** Keep empty folder cards in the gallery. */
  showEmptyFolders: boolean;
  /** Play a muted preview when the pointer rests on a video tile. */
  playVideosOnHover: boolean;
  /** The viewer's volume, 0..1. Previews are always muted. */
  videoVolume: number;
  /** The viewer's mute. */
  videoMuted: boolean;
  /** Set by a hover preview when its tile is clicked, read and cleared by the viewer. Transient. */
  videoResume: { path: string; timeMs: number } | null;
  setShowVideos: (show: boolean) => void;
  setShowEmptyFolders: (show: boolean) => void;
  setPlayVideosOnHover: (play: boolean) => void;
  setVideoVolume: (volume: number) => void;
  setVideoMuted: (muted: boolean) => void;
  setVideoResume: (resume: { path: string; timeMs: number } | null) => void;
  toggleSidebar: () => void;
  setTheme: (theme: ThemeMode) => void;
  setSettingsOpen: (open: boolean) => void;
  setAboutOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setThumbnailSize: (size: number) => void;
  /** Multiplicative grid zoom for wheel and pinch gestures. */
  scaleThumbnailSize: (factor: number) => void;
  /**
   * The grid's measured width (0 while no grid is shown). Transient, never persisted; it lets
   * the zoom keys and menu step by whole columns.
   */
  gridWidth: number;
  setGridWidth: (width: number) => void;
  /** One column fewer (`1`, larger tiles) or one more (`-1`); see `steppedThumbnailSize`. */
  stepGridZoom: (direction: 1 | -1) => void;
  resetThumbnailSize: () => void;
  setSortKey: (key: SortKey) => void;
  toggleSortDirection: () => void;
  setViewMode: (mode: ViewMode) => void;
  setTreeSortKey: (key: SortKey) => void;
  toggleTreeSortDirection: () => void;
  setGroupByFolder: (grouped: boolean) => void;
  setLayout: (layout: GridLayoutMode) => void;
  refreshTree: () => void;
  navigateTo: (path: string, options?: { replace?: boolean; temporary?: boolean }) => void;
  initializeFolder: (path: string) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;
  recordFolderOpened: (path: string) => void;
  recordPhotoOpened: (entry: FileEntry) => void;
  /** Kova moved these to the Trash. */
  forgetPhotos: (paths: string[]) => void;
  /** Kova moved a photo (or an undo moved it back). */
  movePhotoPaths: (moves: { from: string; to: string }[]) => void;
  /** Kova rewrote these: their thumbnails must be fetched again. */
  touchPhotos: (paths: string[]) => void;
  removeRecentFolder: (path: string) => void;
  togglePinned: (path: string) => void;
  openViewer: (path: string, preview?: UIState["viewerPreview"]) => void;
  /** Show a folder and, optionally, one photo in it (used by "Open with"). */
  openTarget: (folder: string, file: string | null) => void;
  clearPendingOpen: () => void;
  closeViewer: () => void;
  setFocusedPath: (path: string | null) => void;
  selectOnly: (path: string) => void;
  toggleSelection: (path: string) => void;
  selectRange: (paths: string[]) => void;
  selectAll: (paths: string[]) => void;
  clearSelection: () => void;
  pruneSelection: (existingPaths: string[]) => void;
}

export const INITIAL_UI_STATE = {
  sidebarCollapsed: false,
  sidebarPeek: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  theme: "system" as ThemeMode,
  thumbnailSize: DEFAULT_THUMBNAIL_SIZE,
  sortKey: "name" as SortKey,
  sortDirection: "asc" as SortDirection,
  viewMode: "folders" as ViewMode,
  treeSortKey: "name" as SortKey,
  treeSortDirection: "asc" as SortDirection,
  groupByFolder: true,
  layout: "grid" as GridLayoutMode,
  treeRefresh: 0,
  currentFolder: null,
  restoreFolder: null,
  history: [] as string[],
  historyIndex: -1,
  restoreScroll: false,
  selectedPaths: [] as string[],
  anchorPath: null,
  focusedPath: null,
  viewerPath: null,
  viewerPreview: null,
  pendingOpenPath: null,
  settingsOpen: false,
  aboutOpen: false,
  shortcutsOpen: false,
  viewerBackdrop: "plain" as ViewerBackdrop,
  showThumbnailRail: false,
  pinnedFolders: [] as string[],
  recentFolders: [] as string[],
  recentPhotos: [] as FileEntry[],
  showVideos: true,
  showEmptyFolders: true,
  playVideosOnHover: true,
  videoVolume: 1,
  videoMuted: false,
  videoResume: null as { path: string; timeMs: number } | null,
  gridWidth: 0,
};

export function clampThumbnailSize(size: number): number {
  return Math.min(MAX_THUMBNAIL_SIZE, Math.max(MIN_THUMBNAIL_SIZE, size));
}

/** More than the palette shows, so hidden videos or missing files still leave it full. */
const MAX_RECENT_PHOTOS = 24;

function touchRecent(recent: string[], path: string): string[] {
  return [path, ...recent.filter((entry) => entry !== path)].slice(0, MAX_RECENT_FOLDERS);
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      ...INITIAL_UI_STATE,
      setShowVideos: (showVideos) => set({ showVideos }),
      setShowEmptyFolders: (showEmptyFolders) => set({ showEmptyFolders }),
      setPlayVideosOnHover: (playVideosOnHover) => set({ playVideosOnHover }),
      setViewerBackdrop: (viewerBackdrop) => set({ viewerBackdrop }),
      setShowThumbnailRail: (showThumbnailRail) => set({ showThumbnailRail }),
      setVideoVolume: (volume) =>
        set({ videoVolume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1 }),
      setVideoMuted: (videoMuted) => set({ videoMuted }),
      setVideoResume: (videoResume) => set({ videoResume }),
      setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),
      toggleSidebar: () =>
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed, sidebarPeek: false })),
      setSidebarPeek: (sidebarPeek) => set({ sidebarPeek }),
      setTheme: (theme) => set({ theme }),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setAboutOpen: (aboutOpen) => set({ aboutOpen }),
      setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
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
      setSortKey: (sortKey) =>
        set((state) => ({
          sortKey,
          sortDirection:
            state.sortKey === sortKey ? state.sortDirection : defaultDirection(sortKey),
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
      navigateTo: (path, options) =>
        set((state) => {
          if (state.currentFolder === path && state.history.length > 0) {
            return state;
          }

          const base = state.history.slice(0, state.historyIndex + 1);
          const next = options?.replace ? [...base.slice(0, -1), path] : [...base, path];
          const history = next.slice(-MAX_HISTORY);

          return {
            currentFolder: path,
            restoreFolder: options?.temporary ? state.restoreFolder : path,
            history,
            historyIndex: history.length - 1,
            restoreScroll: false,
            selectedPaths: [],
            anchorPath: null,
            focusedPath: null,
            viewerPath: null,
            recentFolders: touchRecent(state.recentFolders, path),
          };
        }),
      initializeFolder: (path) =>
        set((state) => {
          const folder = state.currentFolder ?? path;
          if (state.history.length > 0) return state;
          return {
            currentFolder: folder,
            restoreFolder: folder,
            history: [folder],
            historyIndex: 0,
          };
        }),
      goBack: () =>
        set((state) => {
          if (state.historyIndex <= 0) return state;
          const index = state.historyIndex - 1;
          return {
            historyIndex: index,
            restoreScroll: true,
            currentFolder: state.history[index] ?? state.currentFolder,
            restoreFolder: state.history[index] ?? state.restoreFolder,
            selectedPaths: [],
            anchorPath: null,
            focusedPath: null,
            viewerPath: null,
          };
        }),
      goForward: () =>
        set((state) => {
          if (state.historyIndex >= state.history.length - 1) return state;
          const index = state.historyIndex + 1;
          return {
            historyIndex: index,
            restoreScroll: true,
            currentFolder: state.history[index] ?? state.currentFolder,
            restoreFolder: state.history[index] ?? state.restoreFolder,
            selectedPaths: [],
            anchorPath: null,
            focusedPath: null,
            viewerPath: null,
          };
        }),
      goUp: () =>
        set((state) => {
          const parent = state.currentFolder ? parentPath(state.currentFolder) : null;
          if (!parent || !state.currentFolder) return state;

          const base = state.history.slice(0, state.historyIndex + 1);
          const history = [...base, parent].slice(-MAX_HISTORY);
          return {
            currentFolder: parent,
            restoreFolder: parent,
            history,
            historyIndex: history.length - 1,
            restoreScroll: true,
            selectedPaths: [],
            anchorPath: null,
            focusedPath: null,
            viewerPath: null,
            recentFolders: touchRecent(state.recentFolders, parent),
          };
        }),
      recordFolderOpened: (path) =>
        set((state) => ({ recentFolders: touchRecent(state.recentFolders, path) })),
      recordPhotoOpened: (entry) =>
        set((state) => ({
          recentPhotos: [
            entry,
            ...state.recentPhotos.filter((photo) => photo.path !== entry.path),
          ].slice(0, MAX_RECENT_PHOTOS),
        })),
      forgetPhotos: (paths) =>
        set((state) => ({
          recentPhotos: state.recentPhotos.filter((photo) => !paths.includes(photo.path)),
        })),
      movePhotoPaths: (moves) =>
        set((state) => ({
          recentPhotos: state.recentPhotos.map((photo) => {
            const move = moves.find((entry) => entry.from === photo.path);
            return move ? { ...photo, path: move.to, name: basename(move.to) } : photo;
          }),
        })),
      touchPhotos: (paths) =>
        set((state) => ({
          recentPhotos: state.recentPhotos.map((photo) =>
            paths.includes(photo.path)
              ? { ...photo, modifiedAtMs: Math.max(Date.now(), photo.modifiedAtMs + 1) }
              : photo,
          ),
        })),
      removeRecentFolder: (path) =>
        set((state) => ({ recentFolders: state.recentFolders.filter((entry) => entry !== path) })),
      togglePinned: (path) =>
        set((state) => ({
          pinnedFolders: state.pinnedFolders.includes(path)
            ? state.pinnedFolders.filter((entry) => entry !== path)
            : [...state.pinnedFolders, path],
        })),
      // Opening or stepping through the viewer moves the grid's focus (not its selection) to the
      // image being shown, so closing the viewer returns to the same place. Viewing a photo
      // never checks it.
      openViewer: (path, preview = null) =>
        set({ viewerPath: path, focusedPath: path, viewerPreview: preview }),
      closeViewer: () => set({ viewerPath: null, viewerPreview: null }),
      openTarget: (folder, file) => {
        const store = useUIStore.getState();
        store.navigateTo(folder, { temporary: file !== null });
        set({ viewerPath: null, pendingOpenPath: file });
      },
      clearPendingOpen: () => set({ pendingOpenPath: null }),
      setFocusedPath: (focusedPath) => set({ focusedPath }),
      selectOnly: (path) => set({ selectedPaths: [path], anchorPath: path }),
      toggleSelection: (path) =>
        set((state) => ({
          selectedPaths: state.selectedPaths.includes(path)
            ? state.selectedPaths.filter((entry) => entry !== path)
            : [...state.selectedPaths, path],
          anchorPath: path,
        })),
      selectRange: (paths) =>
        set((state) => ({
          selectedPaths: paths,
          anchorPath: state.anchorPath ?? paths[0] ?? null,
        })),
      selectAll: (paths) => set({ selectedPaths: paths, anchorPath: paths[0] ?? null }),
      clearSelection: () => set({ selectedPaths: [], anchorPath: null }),
      pruneSelection: (existingPaths) =>
        set((state) => {
          const existing = new Set(existingPaths);
          const selectedPaths = state.selectedPaths.filter((path) => existing.has(path));
          const anchorPath =
            state.anchorPath && existing.has(state.anchorPath) ? state.anchorPath : null;

          if (
            selectedPaths.length === state.selectedPaths.length &&
            anchorPath === state.anchorPath
          ) {
            return state;
          }

          return { selectedPaths, anchorPath };
        }),
    }),
    {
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
    },
  ),
);
