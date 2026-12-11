import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FolderOpen, ImageOff, Images, Loader2, RotateCw } from "lucide-react";
import { useEditStore } from "@/features/edit/edit-store";
import {
  requestTrash,
  rotatePhotos,
  type TrashRequest,
  VIDEOS_LOCKED_MESSAGE,
} from "@/features/trash/actions";
import { useToastStore } from "@/features/trash/toast-store";
import { pressPhoto } from "@/features/drag/photo-drag";
import { FolderTile } from "@/features/grid/FolderTile";
import { isPreviewUnplayable } from "@/features/grid/HoverPreview";
import type { PreviewPositionReader } from "@/features/grid/HoverPreview";
import { ImageTile } from "@/features/grid/ImageTile";
import { GalleryItemsContext } from "@/features/grid/TileContextMenu";
import type { GalleryItem } from "@/features/grid/items";
import { itemPath } from "@/features/grid/items";
import {
  computeGridLayout,
  GRID_GAP,
  GRID_PADDING,
  gridRightPadding,
} from "@/features/grid/layout";
import {
  computeMasonry,
  masonryMoveVertical,
  visibleHeaders,
  visibleItems,
} from "@/features/grid/masonry";
import type { MasonryLayout } from "@/features/grid/masonry";
import { buildRows, moveVertical } from "@/features/grid/rows";
import type { GridRow } from "@/features/grid/rows";
import { SECTION_HEADER_HEIGHT, SectionHeader } from "@/features/grid/SectionHeader";
import { isVideoKind } from "@/types/gallery";
import { useElementSize } from "@/hooks/use-element-size";
import { useVisibleThumbnails } from "@/features/grid/viewport/use-visible-thumbnails";
import { useFolderPreviewPaths } from "@/features/folders/use-folder-summary";
import type { MetadataMap } from "@/hooks/use-metadata";
import { canPlayVideo } from "@/lib/media/video";
import { thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import type { FileEntry, ImageMeta } from "@/types/gallery";
import { useUIStore } from "@/stores/ui-store";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import type { ApiError } from "@/types/gallery";

const SKELETON_TILES = 18;

/**
 * Before the scroll container is measured the grid cannot virtualize. Render at most a
 * screenful of tiles in that frame instead of every item in a large folder.
 */
const MAX_PLACEHOLDER_TILES = 80;

const scrollPositions = new Map<string, number>();

/** How long the pointer must rest on a video tile before it plays. */
export const HOVER_PLAY_DELAY_MS = 300;
/**
 * After this long on a video tile its preview starts loading, hidden, so it can play the moment
 * the rest delay ends. Short enough to be ready in time, long enough that sweeping the pointer
 * across the grid does not load every tile it crosses.
 */
export const HOVER_PRELOAD_DELAY_MS = 100;
/** Hover never starts this soon after the grid last scrolled. */
export const HOVER_SCROLL_QUIET_MS = 200;

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

interface GalleryViewProps {
  folderPath: string;
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  isLoading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
  /** All photos: `items` are every photo under the folder. */
  allPhotos?: boolean;
  /**
   * Search results: `items` are ranked matches, captioned with their folder, never grouped.
   * `folderPath` is then the results' own key, so each search starts at the top.
   */
  search?: boolean;
  /** Preserve the existing clear gutter below the fixed folder search row while scrolling. */
  fixedTopGutter?: boolean;
  /** Told which photos are on screen, whenever that set changes. */
  onVisiblePathsChange?: (paths: string[]) => void;
}

export function GalleryView({
  folderPath,
  items,
  metadata,
  isLoading,
  error,
  onRetry,
  onOpenFolder,
  onOpenFolderDialog,
  allPhotos = false,
  search = false,
  fixedTopGutter = false,
  onVisiblePathsChange,
}: GalleryViewProps) {
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const selectedPaths = useUIStore((state) => state.selectedPaths);
  const focusedPath = useUIStore((state) => state.focusedPath);
  const viewerOpen = useUIStore((state) => state.viewerPath !== null);
  const groupByFolder = useUIStore((state) => state.groupByFolder);
  const folderCaptions = search || (allPhotos && !groupByFolder);
  const grouped = !search && allPhotos && groupByFolder;
  const layoutMode = useUIStore((state) => state.layout);
  // Each view remembers its own scroll position for the same folder.
  const scrollKey = search ? `search:${folderPath}` : allPhotos ? `all:${folderPath}` : folderPath;

  const [measureRef, size] = useElementSize<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const previousScroll = useRef<{ path: string; offset: number } | null>(null);

  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);

  const setScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      scrollRef.current = node;
      setScrollElement(node);
    },
    [measureRef],
  );

  // Ctrl+scroll and trackpad pinch (delivered as ctrl+wheel) zoom the grid. React's wheel
  // handlers are passive, so listen natively to be able to stop the page from scrolling.
  useEffect(() => {
    if (!scrollElement) return;

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      useUIStore.getState().scaleThumbnailSize(Math.exp(-event.deltaY * 0.002));
    };

    scrollElement.addEventListener("wheel", handleWheel, { passive: false });
    return () => scrollElement.removeEventListener("wheel", handleWheel);
  }, [scrollElement]);

  // The scrollbar, when one shows, is part of the right inset; without one the padding is.
  const rightPadding = gridRightPadding(size.scrollbar);
  const tileWidth = size.width > 0 ? size.width - rightPadding : 0;
  const { columns, tileSize } = computeGridLayout(tileWidth, thumbnailSize);
  // The zoom keys and menu step by whole columns, which needs this width (see `stepGridZoom`).
  const setGridWidth = useUIStore((state) => state.setGridWidth);
  useEffect(() => {
    setGridWidth(tileWidth);
  }, [setGridWidth, tileWidth]);
  useEffect(() => () => setGridWidth(0), [setGridWidth]);
  const { rows, rowOfIndex } = useMemo(
    () => buildRows(items, columns, grouped),
    [items, columns, grouped],
  );
  const virtualize = size.height > 0 && size.width > 0;
  const masonryOn = layoutMode === "masonry" && virtualize;

  const rowStride = tileSize + GRID_GAP;
  const estimateRowSize = useCallback(
    (index: number) => (rows[index]?.kind === "header" ? SECTION_HEADER_HEIGHT : rowStride),
    [rows, rowStride],
  );

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRowSize,
    overscan: 2,
    // By default every scroll event re-renders the grid synchronously, inside the event. Without it
    // React renders once per frame however many scroll events arrived; the overscan rows cover the
    // frame in between.
    useFlushSync: false,
  });

  // The virtualizer caches each row's size and offset. When a window resize or zoom changes the
  // tile size or column count, or new items move the headers, drop that cache before paint;
  // otherwise new row heights are laid over old offsets and tiles overlap or leave gaps.
  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [estimateRowSize, columns, rowVirtualizer]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const selected = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const selectionMode = selectedPaths.length > 0;

  // Hover to play. The grid owns the single preview: one tile at a time, app-wide.
  const playVideosOnHover = useUIStore((state) => state.playVideosOnHover);
  const settingsOpen = useUIStore((state) => state.settingsOpen);
  const shortcutsOpen = useUIStore((state) => state.shortcutsOpen);
  const hoverEnabled = playVideosOnHover && !viewerOpen && !settingsOpen && !shortcutsOpen;
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  // The tile whose preview is loading, hidden, ahead of the rest delay.
  const [preloadPath, setPreloadPath] = useState<string | null>(null);
  const previewReader = useRef<PreviewPositionReader | null>(null);
  const hover = useRef<{
    timer: number;
    preloadTimer: number;
    /** The video tile the preload timer belongs to. */
    preloadFor: string | null;
    lastScrollAt: number;
    pointer: { x: number; y: number } | null;
  }>({
    timer: 0,
    preloadTimer: 0,
    preloadFor: null,
    lastScrollAt: Number.NEGATIVE_INFINITY,
    pointer: null,
  });

  /** Cancels a pending start and stops (and unloads) the preview. */
  const stopHover = useCallback(() => {
    window.clearTimeout(hover.current.timer);
    window.clearTimeout(hover.current.preloadTimer);
    hover.current.preloadFor = null;
    setPreviewPath(null);
    setPreloadPath(null);
  }, []);
  const setPreviewReader = useCallback((reader: PreviewPositionReader | null) => {
    previewReader.current = reader;
  }, []);

  useEffect(
    () =>
      onHoverReset(() => {
        hover.current.pointer = null;
        stopHover();
      }),
    [stopHover],
  );

  // The setting, the viewer and Settings switch hover off; so does leaving the view.
  useEffect(() => {
    if (!hoverEnabled) stopHover();
  }, [hoverEnabled, stopHover]);
  useEffect(() => stopHover, [scrollKey, stopHover]);
  // Any key press stops it (a modifier alone does not: Ctrl or Shift is held for a click).
  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) stopHover();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [stopHover]);
  // One path-to-index map per `items`, shared by click, keyboard and focus handling.
  const indexByPath = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, index) => map.set(itemPath(item), index));
    return map;
  }, [items]);

  // Masonry: each photo keeps the column width and takes its height from its shape. Folders and
  // photos whose shape is not known yet stay square.
  const masonryLayout = useMemo<MasonryLayout | null>(() => {
    if (!masonryOn) return null;
    return computeMasonry({
      items,
      aspectOf: (item) => {
        if (item.kind !== "image") return undefined;
        const meta = metadata?.get(item.entry.path);
        return meta && meta.width > 0 && meta.height > 0 ? meta.width / meta.height : undefined;
      },
      columns,
      columnWidth: tileSize,
      gap: GRID_GAP,
      grouped,
      headerHeight: SECTION_HEADER_HEIGHT,
    });
  }, [masonryOn, items, metadata, columns, tileSize, grouped]);
  const masonryRef = useRef(masonryLayout);
  masonryRef.current = masonryLayout;

  // Scroll position and viewport height drive which masonry tiles exist. Scroll is rAF-throttled.
  const [scrollTop, setScrollTop] = useState(0);
  const scrollFrame = useRef(0);
  useEffect(() => () => window.cancelAnimationFrame(scrollFrame.current), []);
  // Unmounting (search opening over the folder) keeps the place, for a return with
  // `restoreScroll`.
  useEffect(
    () => () => {
      const current = previousScroll.current;
      if (current) scrollPositions.set(current.path, current.offset);
    },
    [],
  );
  const viewportHeight = size.height;

  // When the layout changes (shapes arrived, window resized, a new sort), hold the focused photo,
  // else the first visible one, at the same distance from the top of the view.
  const masonrySnapshot = useRef<{
    key: string;
    layout: MasonryLayout;
    items: GalleryItem[];
    indexByPath: Map<string, number>;
  } | null>(null);
  useLayoutEffect(() => {
    if (!masonryLayout) {
      masonrySnapshot.current = null;
      return;
    }
    const before = masonrySnapshot.current;
    masonrySnapshot.current = { key: scrollKey, layout: masonryLayout, items, indexByPath };
    const element = scrollRef.current;
    if (!element || !before || before.key !== scrollKey || before.layout === masonryLayout) return;

    const top = element.scrollTop;
    // At the very top, a relayout of the same items (the sidebar opening or closing, the window
    // resizing, shapes arriving) stays at the top. Holding a tile still there would leave the
    // view scrolled a little way down as the columns repack.
    if (top <= 0 && before.items === items) return;
    const relative = top - GRID_PADDING;
    const focused = useUIStore.getState().focusedPath;
    let anchor = -1;
    const focusedIndex = focused ? (before.indexByPath.get(focused) ?? -1) : -1;
    if (focusedIndex >= 0) {
      const itemTop = before.layout.top[focusedIndex] ?? 0;
      const itemHeight = before.layout.height[focusedIndex] ?? 0;
      if (itemTop + itemHeight > relative && itemTop < relative + element.clientHeight) {
        anchor = focusedIndex;
      }
    }
    if (anchor < 0) anchor = visibleItems(before.layout, relative, relative + 1)[0] ?? -1;
    const anchorItem = anchor >= 0 ? before.items[anchor] : undefined;
    if (!anchorItem) return;
    const nextIndex = indexByPath.get(itemPath(anchorItem));
    if (nextIndex === undefined) return;

    const offset = (before.layout.top[anchor] ?? 0) - relative;
    const next = Math.max(0, (masonryLayout.top[nextIndex] ?? 0) - offset + GRID_PADDING);
    element.scrollTop = next;
    setScrollTop(next);
    if (previousScroll.current?.path === scrollKey) previousScroll.current.offset = next;
  }, [masonryLayout, scrollKey, items, indexByPath]);

  // All photos reorders in place (a new sort, or dates read in the background): keep the focused
  // photo if it is on screen, else the first visible one, where it is.
  const laidOut = useRef<GridSnapshot | null>(null);
  const justReordered = useRef(false);
  useLayoutEffect(() => {
    const before = laidOut.current;
    const next = { key: scrollKey, items, rows, rowOfIndex, rowStride };
    laidOut.current = next;
    const element = scrollRef.current;
    if (!allPhotos || !virtualize || masonryOn || !element || !before) return;
    if (before.key !== scrollKey || !isReorder(before.items, items)) return;

    justReordered.current = true;
    const focused = useUIStore.getState().focusedPath;
    const anchor = findAnchor(before, focused, element.scrollTop, element.clientHeight);
    if (!anchor) return;
    const index = indexByPath.get(anchor.path) ?? -1;
    if (index < 0) return;
    element.scrollTop = Math.max(0, tileTop(next, index) - anchor.offset);
    if (previousScroll.current?.path === scrollKey) {
      previousScroll.current.offset = element.scrollTop;
    }
  }, [
    allPhotos,
    virtualize,
    masonryOn,
    scrollKey,
    items,
    rows,
    rowOfIndex,
    rowStride,
    indexByPath,
  ]);

  // A folder opens at the top, or where it was left when the user is retracing their steps
  // (`restoreScroll`). The offset is saved against the folder that owned the scroll container.
  // The loading skeleton replaces that container, so this also runs when a new one attaches:
  // until then the virtualizer has placed it at the offset of the folder just left.
  useEffect(() => {
    let current = previousScroll.current;
    if (current?.path !== scrollKey) {
      if (current) scrollPositions.set(current.path, current.offset);
      const saved = useUIStore.getState().restoreScroll ? scrollPositions.get(scrollKey) : 0;
      current = { path: scrollKey, offset: saved ?? 0 };
      previousScroll.current = current;
    }

    if (!scrollElement) return;
    const { offset } = current;
    scrollElement.scrollTop = offset;
    setScrollTop(offset);
  }, [scrollKey, scrollElement]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    // Only when there is a hover to stop: this runs for every scroll event.
    if (hover.current.preloadFor !== null || previewPath !== null || preloadPath !== null) {
      stopHover();
    }
    hover.current.lastScrollAt = Date.now();
    if (previousScroll.current?.path === scrollKey) {
      previousScroll.current.offset = element.scrollTop;
    }
    if ((!masonryOn && !fixedTopGutter) || scrollFrame.current) return;
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = 0;
      setScrollTop(scrollRef.current?.scrollTop ?? 0);
    });
  };

  // Roving focus follows the store so arrow keys, clicks, and virtual scrolling agree.
  /**
   * The focus last scrolled to. Only a change of focus scrolls: a relayout (the sidebar opening or
   * closing, a resize, zoom, a re-sort, new shapes) leaves the view where it is.
   */
  const lastScrolledFocus = useRef<string | null>(null);
  useEffect(() => {
    // A reorder keeps the view where it is rather than following the focused photo.
    const reordered = justReordered.current;
    justReordered.current = false;
    if (!focusedPath) return;
    const index = indexByPath.get(focusedPath) ?? -1;
    if (index < 0) return;

    const masonry = masonryRef.current;
    const element = scrollRef.current;
    const focusChanged = lastScrolledFocus.current !== focusedPath;
    lastScrolledFocus.current = focusedPath;
    if (masonry && element) {
      // A re-sort or new shapes are held still by the anchor instead.
      if (focusChanged && !reordered) {
        const top = (masonry.top[index] ?? 0) + GRID_PADDING;
        const bottom = top + (masonry.height[index] ?? 0);
        const view = element.clientHeight;
        let next = element.scrollTop;
        if (top - GRID_GAP < next) next = Math.max(0, top - GRID_PADDING);
        else if (bottom + GRID_GAP > next + view) next = bottom + GRID_PADDING - view;
        if (next !== element.scrollTop) {
          element.scrollTop = next;
          setScrollTop(next);
        }
      }
    } else if (virtualize && focusChanged && !reordered) {
      rowVirtualizer.scrollToIndex(rowOfIndex[index] ?? 0, { align: "auto" });
    }

    // While the viewer is open the grid is inert; focus returns when it closes.
    if (viewerOpen) return;

    let frame = 0;
    let attempts = 0;
    const focusTile = () => {
      // Typing elsewhere (the search field over the grid) keeps its focus.
      const active = document.activeElement;
      if (
        (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
        !scrollRef.current?.contains(active)
      ) {
        return;
      }
      const tile = scrollRef.current?.querySelector<HTMLElement>(`[data-gallery-index="${index}"]`);
      if (tile) tile.focus({ preventScroll: true });
      // A masonry tile may not be rendered until the scroll above has been drawn.
      else if (masonry && attempts++ < 3) frame = window.requestAnimationFrame(focusTile);
    };
    frame = window.requestAnimationFrame(focusTile);
    return () => window.cancelAnimationFrame(frame);
  }, [focusedPath, rowOfIndex, indexByPath, virtualize, rowVirtualizer, viewerOpen]);

  // Mounted images, and mounted folder cards (whose preview thumbnails are on screen too).
  const { visiblePaths, visibleFolders } = useMemo(() => {
    const paths: string[] = [];
    const folders: string[] = [];
    const add = (item: GalleryItem | undefined) => {
      if (item?.kind === "image") paths.push(item.entry.path);
      else if (item?.kind === "folder") folders.push(item.entry.path);
    };

    if (!virtualize) {
      items.slice(0, MAX_PLACEHOLDER_TILES).forEach(add);
    } else if (masonryLayout) {
      const from = scrollTop - GRID_PADDING - viewportHeight;
      for (const index of visibleItems(masonryLayout, from, from + 3 * viewportHeight)) {
        add(items[index]);
      }
    } else {
      for (const virtualRow of virtualRows) {
        const row = rows[virtualRow.index];
        if (row?.kind !== "tiles") continue;
        items.slice(row.start, row.end).forEach(add);
      }
    }
    return { visiblePaths: paths, visibleFolders: folders };
  }, [virtualize, virtualRows, rows, items, masonryLayout, scrollTop, viewportHeight]);

  // Rendered by every branch below, so the queue always hears what is on screen.
  const visibleReporter = <VisibleThumbnails images={visiblePaths} folders={visibleFolders} />;

  const visibleRef = useRef(visiblePaths);
  visibleRef.current = visiblePaths;
  const visibleKey = visiblePaths.join("\u0000");
  useEffect(() => {
    onVisiblePathsChange?.(visibleRef.current);
  }, [visibleKey, onVisiblePathsChange]);

  const previewing =
    hoverEnabled && previewPath !== null && indexByPath.has(previewPath) ? previewPath : null;
  const preloading =
    hoverEnabled && preloadPath !== null && indexByPath.has(preloadPath) ? preloadPath : null;

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = hover.current;
    const last = state.pointer;
    state.pointer = { x: event.clientX, y: event.clientY };

    // A held button is a drag or a non-primary click, and touch has no hover.
    if (!hoverAllowed() || !hoverEnabled || event.buttons !== 0 || event.pointerType === "touch") {
      stopHover();
      return;
    }
    const tile =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-gallery-index]")
        : null;
    const item = tile ? items[Number(tile.dataset.galleryIndex)] : undefined;
    if (!item || item.kind !== "image" || !isVideoKind(item.entry.kind)) {
      stopHover();
      return;
    }

    const path = item.entry.path;
    if (previewPath !== null && previewPath !== path) setPreviewPath(null);
    if (previewPath === path) return;

    // Content scrolling under a still pointer can make the browser report a move at the same
    // spot; only real movement counts.
    if (last && last.x === event.clientX && last.y === event.clientY) return;

    window.clearTimeout(state.timer);
    if (Date.now() - state.lastScrollAt < HOVER_SCROLL_QUIET_MS) return;
    if (isPreviewUnplayable(path)) return;
    if (!canPlayVideo(item.entry.kind, metadata?.get(path)?.codec)) return;
    // The first real move on a new video tile starts the preload timer; moving within the tile
    // only restarts the rest delay.
    if (state.preloadFor !== path) {
      state.preloadFor = path;
      window.clearTimeout(state.preloadTimer);
      setPreloadPath(null);
      state.preloadTimer = window.setTimeout(() => setPreloadPath(path), HOVER_PRELOAD_DELAY_MS);
    }
    state.timer = window.setTimeout(() => {
      setPreloadPath(path);
      setPreviewPath(path);
    }, HOVER_PLAY_DELAY_MS);
  };

  const handlePointerLeave = () => {
    hover.current.pointer = null;
    stopHover();
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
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
  };

  const selectItem = (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => {
    // Only the first click of a double-click counts. Opening a folder swaps the grid under the
    // pointer, so the second click would otherwise act on whatever tile lands there.
    if (event.detail > 1) return;

    const store = useUIStore.getState();
    const path = itemPath(item);
    store.setFocusedPath(path);

    if (event.shiftKey && store.anchorPath) {
      const anchorIndex = indexByPath.get(store.anchorPath) ?? -1;
      const targetIndex = indexByPath.get(path) ?? -1;
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        store.selectRange(items.slice(start, end + 1).map(itemPath));
        return;
      }
    }

    // Shift with nothing to extend from simply starts a selection.
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      store.toggleSelection(path);
      return;
    }

    // Selection mode: once anything is checked, a plain click checks or unchecks instead of
    // opening. See docs/interaction.md.
    if (store.selectedPaths.length > 0) {
      store.toggleSelection(path);
      return;
    }

    // Otherwise a plain click opens: folders navigate, photos open the viewer, and nothing
    // is checked.
    if (item.kind === "folder") {
      onOpenFolder(item.entry.path);
      return;
    }

    // A click on a playing preview opens the viewer at the same moment.
    if (previewing === path) {
      const timeMs = previewReader.current?.();
      if (timeMs !== null && timeMs !== undefined) store.setVideoResume({ path, timeMs });
    }
    store.openViewer(path);
  };

  // Tiles are memoized, so they get a handler that never changes and always runs the latest
  // `selectItem` (which reads this render's items and preview).
  // Tile menus read the items when they open (see TileContextMenu).
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const getItems = useCallback(() => itemsRef.current, []);

  const selectItemRef = useRef(selectItem);
  selectItemRef.current = selectItem;
  const onSelect = useCallback(
    (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => selectItemRef.current(event, item),
    [],
  );

  // A focused tile is a button, and Space activates a button on key-up. Space already toggles
  // the selection on key-down, so cancel the activation or the click would toggle it back.
  const handleKeyUp = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === " ") event.preventDefault();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (items.length === 0) return;

    const store = useUIStore.getState();
    const focusedIndex = store.focusedPath ? (indexByPath.get(store.focusedPath) ?? -1) : -1;
    const anchorIndex = store.anchorPath ? (indexByPath.get(store.anchorPath) ?? -1) : focusedIndex;
    const currentIndex = focusedIndex >= 0 ? focusedIndex : 0;

    const moveTo = (index: number, extend: boolean) => {
      const next = Math.min(items.length - 1, Math.max(0, index));
      const target = items[next];
      if (!target) return;
      const path = itemPath(target);
      store.setFocusedPath(path);
      if (extend) {
        const start = Math.min(anchorIndex >= 0 ? anchorIndex : currentIndex, next);
        const end = Math.max(anchorIndex >= 0 ? anchorIndex : currentIndex, next);
        store.selectRange(items.slice(start, end + 1).map(itemPath));
      }
    };

    // Sections leave short rows, so Up and Down follow the rows rather than the column count.
    const below = (delta: 1 | -1) =>
      masonryLayout
        ? masonryMoveVertical(masonryLayout, currentIndex, delta)
        : grouped
          ? moveVertical(rows, rowOfIndex, currentIndex, delta)
          : currentIndex + delta * columns;

    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        moveTo(currentIndex + 1, event.shiftKey);
        return;
      case "ArrowLeft":
        event.preventDefault();
        moveTo(currentIndex - 1, event.shiftKey);
        return;
      case "ArrowDown":
        event.preventDefault();
        moveTo(below(1), event.shiftKey);
        return;
      case "ArrowUp":
        event.preventDefault();
        moveTo(below(-1), event.shiftKey);
        return;
      case "Home":
        event.preventDefault();
        moveTo(0, event.shiftKey);
        return;
      case "End":
        event.preventDefault();
        moveTo(items.length - 1, event.shiftKey);
        return;
      case "Delete": {
        // Trash the selection: its photos and its folders together (decided 2026-12-08).
        if (store.selectedPaths.length === 0) return;
        event.preventDefault();
        const chosenPaths = store.selectedPaths;
        const request: TrashRequest = { photos: [], folders: [] };
        const take = (item: GalleryItem) => {
          if (item.kind === "image") request.photos.push(item.entry.path);
          else request.folders.push({ path: item.entry.path, name: item.entry.name });
        };
        // Fast path: a selection made by Ctrl+A or a range is already in grid order, so one
        // merge pass over both lists finds every item without any lookups.
        let matched = 0;
        for (const item of items) {
          if (matched < chosenPaths.length && item.entry.path === chosenPaths[matched]) {
            matched += 1;
            take(item);
          }
        }
        if (matched < chosenPaths.length) {
          // Selected in another order (ctrl-clicks): mark positions through the index map.
          const marked = new Uint8Array(items.length);
          for (const path of chosenPaths) {
            const index = indexByPath.get(path);
            if (index !== undefined) marked[index] = 1;
          }
          request.photos.length = 0;
          request.folders.length = 0;
          items.forEach((item, index) => {
            if (marked[index] === 1) take(item);
          });
        }
        requestTrash(request);
        return;
      }
      case "r":
      case "R": {
        // Quick rotate: the selection if there is one, otherwise the focused photo.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        const chosen =
          store.selectedPaths.length > 0
            ? store.selectedPaths
            : store.focusedPath
              ? [store.focusedPath]
              : [];
        const chosenSet = new Set(chosen);
        const photos = items.filter(
          (item) => item.kind === "image" && chosenSet.has(itemPath(item)),
        );
        const videoCount = photos.filter(
          (item) => item.kind === "image" && isVideoKind(item.entry.kind),
        ).length;
        const stills = photos.filter(
          (item) => item.kind === "image" && !isVideoKind(item.entry.kind),
        );
        const editable = stills.filter(
          (item) => item.kind === "image" && item.entry.kind !== "gif",
        );
        if (editable.length === 0) {
          if (videoCount > 0) {
            useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
          } else if (photos.length > 0) {
            useToastStore
              .getState()
              .show({ kind: "info", message: "GIF images can't be edited yet" });
          }
          return;
        }
        void rotatePhotos(editable.map(itemPath), !event.shiftKey, videoCount);
        return;
      }
      case "e":
      case "E": {
        // Edit the focused photo: opens it in the viewer, in edit mode.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const item = items[currentIndex];
        if (!item || item.kind !== "image") return;
        event.preventDefault();
        if (isVideoKind(item.entry.kind)) {
          useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
          return;
        }
        if (item.entry.kind === "gif") {
          useToastStore
            .getState()
            .show({ kind: "info", message: "GIF images can't be edited yet" });
          return;
        }
        const meta = metadata?.get(item.entry.path);
        store.openViewer(item.entry.path);
        if (meta) {
          useEditStore.getState().begin({
            path: item.entry.path,
            modifiedAtMs: item.entry.modifiedAtMs,
            width: meta.width,
            height: meta.height,
          });
        }
        return;
      }
      case " ":
        if (store.focusedPath) {
          event.preventDefault();
          store.toggleSelection(store.focusedPath);
        }
        return;
      case "Enter": {
        const item = items[currentIndex];
        if (!item) return;
        event.preventDefault();
        if (item.kind === "folder") {
          onOpenFolder(item.entry.path);
        } else {
          store.openViewer(item.entry.path);
        }
        return;
      }
      default:
    }
  };

  const renderRow = (row: GridRow) => {
    if (row.kind === "header") {
      return (
        <SectionHeader
          rootPath={folderPath}
          folder={row.folder}
          count={row.count}
          onOpenFolder={onOpenFolder}
        />
      );
    }

    return (
      <div
        className="grid h-full"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: GRID_GAP }}
      >
        {items.slice(row.start, row.end).map((item, column) => (
          <Tile
            key={itemPath(item)}
            item={item}
            index={row.start + column}
            tileSize={tileSize}
            meta={item.kind === "image" ? metadata?.get(item.entry.path) : undefined}
            selected={selected.has(itemPath(item))}
            selectionMode={selectionMode}
            focused={focusedPath === itemPath(item)}
            folderCaption={folderCaptions}
            previewing={previewing === itemPath(item)}
            preloading={preloading === itemPath(item)}
            onPreviewReader={setPreviewReader}
            onPreviewEnd={stopHover}
            onSelect={onSelect}
          />
        ))}
      </div>
    );
  };

  const renderMasonry = (layout: MasonryLayout) => {
    const from = scrollTop - GRID_PADDING - viewportHeight;
    const to = from + 3 * viewportHeight;
    const contentWidth = columns * tileSize + (columns - 1) * GRID_GAP;

    return (
      <div className="relative w-full" style={{ height: layout.totalHeight }}>
        {visibleHeaders(layout, from, to).map((headerIndex) => {
          const header = layout.headers[headerIndex];
          if (!header) return null;
          return (
            <div
              key={`header-${header.firstIndex}`}
              className="absolute"
              style={{
                left: 0,
                top: header.top,
                width: contentWidth,
                height: SECTION_HEADER_HEIGHT,
              }}
            >
              <SectionHeader
                rootPath={folderPath}
                folder={header.folder}
                count={header.count}
                onOpenFolder={onOpenFolder}
              />
            </div>
          );
        })}
        {visibleItems(layout, from, to).map((index) => {
          const item = items[index];
          if (!item) return null;
          const height = layout.height[index] ?? tileSize;
          return (
            <div
              key={itemPath(item)}
              className="absolute"
              style={{
                left: layout.left[index],
                top: layout.top[index],
                width: tileSize,
                height,
              }}
            >
              <Tile
                item={item}
                index={index}
                tileSize={tileSize}
                bucketSize={Math.min(tileSize, height)}
                meta={item.kind === "image" ? metadata?.get(item.entry.path) : undefined}
                selected={selected.has(itemPath(item))}
                selectionMode={selectionMode}
                focused={focusedPath === itemPath(item)}
                folderCaption={folderCaptions}
                previewing={previewing === itemPath(item)}
                preloading={preloading === itemPath(item)}
                onPreviewReader={setPreviewReader}
                onPreviewEnd={stopHover}
                onSelect={onSelect}
              />
            </div>
          );
        })}
      </div>
    );
  };

  if (error) {
    return (
      <section className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        {visibleReporter}
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <ImageOff className="size-5" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-medium">This folder could not be opened</h2>
        <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{error.message}</p>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            onClick={onOpenFolderDialog}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/85"
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            Open another folder
          </button>
        </div>
      </section>
    );
  }

  if (isLoading && items.length === 0) {
    return (
      <section className="flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div
          className="flex-1 overflow-hidden"
          style={{ paddingInline: GRID_PADDING, paddingTop: GRID_PADDING }}
          aria-busy="true"
          aria-label="Loading folder"
        >
          <div
            className="grid gap-2"
            style={{
              gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${thumbnailSize}px), 1fr))`,
            }}
          >
            {Array.from({ length: SKELETON_TILES }, (_, index) => (
              <div
                key={index}
                className="aspect-square animate-pulse rounded-tile bg-muted/60"
                aria-hidden="true"
              />
            ))}
          </div>
          <span className="sr-only">
            <Loader2 className="animate-spin" /> Loading folder
          </span>
        </div>
      </section>
    );
  }

  if (items.length === 0) {
    return (
      <section className="flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div className="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
          <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Images className="size-5" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-medium">
            {allPhotos
              ? "No photos or videos in this folder or its subfolders"
              : "This folder is empty"}
          </h2>
          <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
            {allPhotos
              ? "Add photos or videos, or open a different folder."
              : "Kova shows photos and videos directly inside the selected folder. Add some or open a different folder."}
          </p>
          <button
            type="button"
            onClick={onOpenFolderDialog}
            className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted"
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            Open folder
          </button>
        </div>
      </section>
    );
  }

  return (
    <GalleryItemsContext.Provider value={getItems}>
      <section className="flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div
          ref={setScrollRef}
          onScroll={handleScroll}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onPointerDown={handlePointerDown}
          onDragStart={stopHover}
          onContextMenu={stopHover}
          tabIndex={0}
          role="region"
          aria-labelledby="gallery-heading"
          aria-describedby="gallery-help"
          style={
            fixedTopGutter && scrollTop > 0
              ? { clipPath: `inset(${GRID_PADDING}px 0 0)` }
              : undefined
          }
          className="kova-scrollbar min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/40"
        >
          <p id="gallery-help" className="sr-only">
            Use the arrow keys to move between items, Enter to open a folder or photo, Space to
            select, and Escape to clear the selection.
          </p>

          <div
            style={{
              paddingTop: GRID_PADDING,
              paddingBottom: GRID_PADDING,
              paddingLeft: GRID_PADDING,
              // With the scrollbar beside it, the same 10px as the left; see gridRightPadding.
              paddingRight: rightPadding,
            }}
          >
            {masonryLayout ? (
              renderMasonry(masonryLayout)
            ) : virtualize ? (
              <div className="relative w-full" style={{ height: rowVirtualizer.getTotalSize() }}>
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) return null;

                  return (
                    <div
                      key={virtualRow.key}
                      className="absolute left-0 top-0 w-full"
                      style={{
                        height: row.kind === "header" ? SECTION_HEADER_HEIGHT : tileSize,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      {renderRow(row)}
                    </div>
                  );
                })}
              </div>
            ) : (
              rows
                .filter(
                  (row) =>
                    (row.kind === "header" ? row.firstIndex : row.start) < MAX_PLACEHOLDER_TILES,
                )
                .map((row) =>
                  row.kind === "header" ? (
                    <div key={`header-${row.firstIndex}`} style={{ height: SECTION_HEADER_HEIGHT }}>
                      {renderRow(row)}
                    </div>
                  ) : (
                    <div
                      key={`tiles-${row.start}`}
                      style={{ height: tileSize, marginBottom: GRID_GAP }}
                    >
                      {renderRow(row)}
                    </div>
                  ),
                )
            )}
          </div>
        </div>
      </section>
    </GalleryItemsContext.Provider>
  );
}

/** What is needed to find where a photo was drawn. */
interface GridSnapshot {
  key: string;
  items: GalleryItem[];
  rows: GridRow[];
  rowOfIndex: Int32Array;
  rowStride: number;
}

/** The same number of items in a different order. */
function isReorder(before: GalleryItem[], after: GalleryItem[]): boolean {
  if (before === after || before.length !== after.length) return false;
  return before.some((item, index) => item.entry.path !== after[index]?.entry.path);
}

function indexByPathOf(items: GalleryItem[], path: string): number {
  return items.findIndex((item) => itemPath(item) === path);
}

/** Distance from the top of the scrolled content to the row holding item `index`. */
function tileTop(grid: GridSnapshot, index: number): number {
  let top = GRID_PADDING;
  const target = grid.rowOfIndex[index] ?? 0;
  for (let row = 0; row < target; row += 1) {
    top += grid.rows[row]?.kind === "header" ? SECTION_HEADER_HEIGHT : grid.rowStride;
  }
  return top;
}

/** The photo to hold still, and how far below the top of the view it is. */
function findAnchor(
  grid: GridSnapshot,
  focusedPath: string | null,
  scrollTop: number,
  height: number,
): { path: string; offset: number } | null {
  const at = (index: number) => {
    const item = grid.items[index];
    return item ? { path: itemPath(item), offset: tileTop(grid, index) - scrollTop } : null;
  };

  if (focusedPath) {
    const focused = at(indexByPathOf(grid.items, focusedPath));
    if (focused && focused.offset + grid.rowStride > 0 && focused.offset < height) return focused;
  }

  let top = GRID_PADDING;
  for (const row of grid.rows) {
    const rowHeight = row.kind === "header" ? SECTION_HEADER_HEIGHT : grid.rowStride;
    // The first tile row that still shows more than its trailing gap.
    if (row.kind === "tiles" && top + rowHeight - GRID_GAP > scrollTop) return at(row.start);
    top += rowHeight;
  }
  return null;
}

interface TileProps {
  item: GalleryItem;
  index: number;
  tileSize: number;
  /** Shorter side of a non-square (masonry) tile. */
  bucketSize?: number;
  /** The photo's details; each tile gets only its own, so new details re-render only it. */
  meta: ImageMeta | undefined;
  selected: boolean;
  /** True while anything is checked: unchecked tiles then show an empty check. */
  selectionMode: boolean;
  focused: boolean;
  /** Name each photo's folder in its hover caption. */
  folderCaption: boolean;
  previewing: boolean;
  preloading: boolean;
  onPreviewReader: (reader: PreviewPositionReader | null) => void;
  onPreviewEnd: () => void;
  onSelect: (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => void;
}

/**
 * Memoized: scrolling, hovering and focus re-render the grid often, and only the tiles whose props
 * changed need to render again. Every prop is a primitive or keeps its identity between renders.
 */
const Tile = memo(function Tile({
  item,
  index,
  tileSize,
  bucketSize,
  meta,
  selected,
  selectionMode,
  focused,
  folderCaption,
  previewing,
  preloading,
  onPreviewReader,
  onPreviewEnd,
  onSelect,
}: TileProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => onSelect(event, item);

  if (item.kind === "folder") {
    return (
      <FolderTile
        entry={item.entry}
        tileSize={tileSize}
        index={index}
        selected={selected}
        selectionMode={selectionMode}
        focused={focused}
        onClick={handleClick}
      />
    );
  }

  return (
    <ImageTile
      entry={item.entry}
      meta={meta}
      tileSize={tileSize}
      bucketSize={bucketSize}
      index={index}
      selected={selected}
      selectionMode={selectionMode}
      focused={focused}
      captionFolder={folderCaption ? item.folder : undefined}
      onClick={handleClick}
      previewing={previewing}
      preloading={preloading}
      onPreviewReader={onPreviewReader}
      onPreviewEnd={onPreviewEnd}
    />
  );
});

/**
 * Tells the thumbnail queue what is on screen: the mounted images plus the preview files of the
 * mounted folder cards. Its own component, so a folder summary arriving re-renders only this.
 */
function VisibleThumbnails({ images, folders }: { images: string[]; folders: string[] }) {
  return folders.length > 0 ? (
    <VisibleWithFolderPreviews images={images} folders={folders} />
  ) : (
    <VisibleImages images={images} />
  );
}

function VisibleImages({ images }: { images: string[] }) {
  useVisibleThumbnails(images);
  return null;
}

function VisibleWithFolderPreviews({ images, folders }: { images: string[]; folders: string[] }) {
  const previews = useFolderPreviewPaths(folders);
  useVisibleThumbnails(previews.length > 0 ? [...images, ...previews] : images);
  return null;
}
