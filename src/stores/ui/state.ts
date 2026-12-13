import type { StoreApi } from "zustand";
import {
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_THUMBNAIL_SIZE,
  type GridLayoutMode,
  type ViewMode,
  type ViewerBackdrop,
} from "@/stores/ui/options";
import type { FileEntry, SortDirection, SortKey, ThemeMode } from "@/types/gallery";

/** The window's chrome: the sidebar, the theme, the dialogs, the viewer's frame. */
export interface UIAppearance {
  sidebarCollapsed: boolean;
  /** A collapsed sidebar is previewed open under the pointer. Transient: never persisted. */
  sidebarPeek: boolean;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  setSidebarPeek: (peek: boolean) => void;
  toggleSidebar: () => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  /** The Settings dialog is open. Transient: never persisted. */
  settingsOpen: boolean;
  /** The About dialog is open. Transient: never persisted. */
  aboutOpen: boolean;
  /** The keyboard shortcuts dialog is open. Transient: never persisted. */
  shortcutsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  setAboutOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  viewerBackdrop: ViewerBackdrop;
  setViewerBackdrop: (backdrop: ViewerBackdrop) => void;
  showThumbnailRail: boolean;
  setShowThumbnailRail: (show: boolean) => void;
}

/** The tiles' size, and the zoom that changes it. */
export interface UIThumbnails {
  thumbnailSize: number;
  setThumbnailSize: (size: number) => void;
  /** Multiplicative grid zoom for wheel and pinch gestures. */
  scaleThumbnailSize: (factor: number) => void;
  resetThumbnailSize: () => void;
  /**
   * The grid's measured width (0 while no grid is shown). Transient, never persisted; it lets
   * the zoom keys and menu step by whole columns.
   */
  gridWidth: number;
  setGridWidth: (width: number) => void;
  /** One column fewer (`1`, larger tiles) or one more (`-1`); see `steppedThumbnailSize`. */
  stepGridZoom: (direction: 1 | -1) => void;
}

/** What the grid shows and how it is ordered. */
export interface UIBrowsing {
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
  setSortKey: (key: SortKey) => void;
  toggleSortDirection: () => void;
  setViewMode: (mode: ViewMode) => void;
  setTreeSortKey: (key: SortKey) => void;
  toggleTreeSortDirection: () => void;
  setGroupByFolder: (grouped: boolean) => void;
  setLayout: (layout: GridLayoutMode) => void;
  refreshTree: () => void;
}

/** Where the user is, and how they got there. */
export interface UINavigation {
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
  navigateTo: (path: string, options?: { replace?: boolean; temporary?: boolean }) => void;
  initializeFolder: (path: string) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;
}

/** Folders and photos the user has seen, and what Kova did to them since. */
export interface UILibrary {
  pinnedFolders: string[];
  recentFolders: string[];
  /** Photos opened in the viewer, newest first: where each visit started and where it ended. */
  recentPhotos: FileEntry[];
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
}

/** The checked tiles in the grid. */
export interface UISelection {
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
  setFocusedPath: (path: string | null) => void;
  selectOnly: (path: string) => void;
  toggleSelection: (path: string) => void;
  selectRange: (paths: string[]) => void;
  selectAll: (paths: string[]) => void;
  clearSelection: () => void;
  pruneSelection: (existingPaths: string[]) => void;
}

/** The photo shown over the grid. */
export interface UIViewer {
  /** Path of the image open in the viewer. Transient: never persisted. */
  viewerPath: string | null;
  /** Pointer opening and its tile preview, when loaded. Never persisted. */
  viewerPreview: { src: string | null; modifiedAtMs: number } | null;
  /** A photo to open in the viewer as soon as its folder's listing has loaded. Transient. */
  pendingOpenPath: string | null;
  openViewer: (path: string, preview?: UIViewer["viewerPreview"]) => void;
  /** Show a folder and, optionally, one photo in it (used by "Open with"). */
  openTarget: (folder: string, file: string | null) => void;
  clearPendingOpen: () => void;
  closeViewer: () => void;
}

export interface UIState
  extends UIAppearance, UIThumbnails, UIBrowsing, UINavigation, UILibrary, UISelection, UIViewer {}

export type UISet = StoreApi<UIState>["setState"];
export type UIGet = StoreApi<UIState>["getState"];

/** The action half of a domain: what a slice provides, without its data fields. */
export type Actions<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: T[K];
};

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
