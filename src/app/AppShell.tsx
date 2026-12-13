import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { FolderOpen, Images } from "lucide-react";
import { AboutDialog } from "@/app/AboutDialog";
import { Activity } from "@/app/Activity";
import { SelectionPill } from "@/app/SelectionPill";
import { Sidebar } from "@/app/Sidebar";
import { SidebarResizeHandle } from "@/app/SidebarResizeHandle";
import { ShortcutsDialog } from "@/app/ShortcutsDialog";
import { TitleBar } from "@/app/TitleBar";
import { Toaster } from "@/components/shared/toaster";
import { FolderActionDialogs } from "@/features/folders/FolderActionDialogs";
import { GalleryFolderMenu } from "@/features/folders/FolderContextMenu";
import { useToastStore } from "@/features/trash/toast-store";
import { TrashConfirmDialog } from "@/features/trash/TrashConfirmDialog";
import { WindowResizeHandles } from "@/components/shared/window-resize-handles";
import { GalleryView } from "@/features/grid/GalleryView";
import { CommandPalette } from "@/features/palette/CommandPalette";
import { SearchBar } from "@/features/search/bar/SearchBar";
import { searchMatches } from "@/features/search/results/matches";
import { SearchResultsView } from "@/features/search/results/SearchResultsView";
import { SetupDialog } from "@/features/search/SetupDialog";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { useSearchEvents, useSearchWork } from "@/features/search/use-search-status";
import { buildGalleryItems, buildTreeItems, imagePaths, itemPath } from "@/features/grid/items";
import { useAppShortcuts } from "@/app/shortcuts/use-app-shortcuts";
import { useEditProgressEvents } from "@/features/edit/session/use-edit-progress";
import { DragGhost } from "@/features/drag/DragGhost";
import { useLaunchTarget } from "@/app/shell/use-launch-target";
import { useFolderListing, useSpecialDirs } from "@/features/folders/use-folder-listing";
import { useVisibleFolderItems } from "@/features/folders/use-folder-summary";
import { useMetadata } from "@/hooks/use-metadata";
import { useMetadataProgress, useThumbProgress } from "@/hooks/use-progress-events";
import { useSidebarPeek } from "@/app/sidebar/use-sidebar-peek";
import { useThemeSync } from "@/hooks/use-theme-sync";
import { useTreeListing } from "@/features/tree/use-tree-listing";
import { useAspectRatios } from "@/hooks/use-aspect-ratios";
import { useVisibleMetadata } from "@/hooks/use-visible-metadata";
import { useWindowState } from "@/app/shell/use-window-state";
import { errorMessage } from "@/lib/bindings";
import { parentPath } from "@/lib/format";
import { chooseFolder } from "@/lib/tauri/dialog";
import { sortGalleryItems } from "@/lib/sort";
import { cn } from "@/lib/utils";
import { installHoverLifecycle } from "@/lib/hover";
import { useUIStore } from "@/stores/ui-store";
import type { CSSProperties } from "react";
import type { FileEntry, SortOptions } from "@/types/gallery";

/** The sidebar's slide (`--dur-sidebar` in theme.css). */
const SIDEBAR_SLIDE_MS = 200;

const ViewerSlot = lazy(() =>
  import("@/features/viewer/Viewer").then((module) => ({ default: module.ViewerSlot })),
);
const SettingsDialog = lazy(() =>
  import("@/app/SettingsDialog").then((module) => ({ default: module.SettingsDialog })),
);

export function AppShell() {
  useThemeSync();
  useEffect(installHoverLifecycle, []);
  const windowState = useWindowState();

  const currentFolder = useUIStore((state) => state.currentFolder);
  const navigateTo = useUIStore((state) => state.navigateTo);
  const initializeFolder = useUIStore((state) => state.initializeFolder);
  const sortKey = useUIStore((state) => state.sortKey);
  const sortDirection = useUIStore((state) => state.sortDirection);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const sidebarPeek = useUIStore((state) => state.sidebarPeek);
  const sidebarWidth = useUIStore((state) => state.sidebarWidth);
  const viewerOpen = viewerPath !== null;
  const sidebarOpen = !sidebarCollapsed && !viewerOpen;
  const setSidebarHover = useSidebarPeek();
  const peekShown = sidebarPeek && !viewerOpen;
  // The preview covers the title bar until it has finished sliding away, so the breadcrumb does
  // not pop over it on the way out.
  const [overTitleBar, setOverTitleBar] = useState(peekShown);
  useEffect(() => {
    if (peekShown) {
      setOverTitleBar(true);
      return;
    }
    const timer = window.setTimeout(() => setOverTitleBar(false), SIDEBAR_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [peekShown]);
  // The preview belongs to the pointer; a photo opening takes the sidebar away entirely.
  useEffect(() => {
    if (viewerOpen) useUIStore.getState().setSidebarPeek(false);
  }, [viewerOpen]);
  const shellRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    // Commit both viewer entry and return to the grid before restoring manual-toggle motion.
    // Flushing here also finishes any sidebar slide interrupted by opening a photo.
    shell.style.setProperty("--dur-sidebar", "0ms");
    void shell.offsetWidth;
    shell.style.removeProperty("--dur-sidebar");
  }, [viewerOpen]);
  // The title bar's slot for the open photo's tools; the viewer renders into it.
  const [viewerTools, setViewerTools] = useState<HTMLElement | null>(null);
  const backToGrid = useRef<(() => void) | null>(null);
  const pendingOpenPath = useUIStore((state) => state.pendingOpenPath);

  const sort = useMemo<SortOptions>(
    () => ({ key: sortKey, direction: sortDirection }),
    [sortKey, sortDirection],
  );

  // The search field sits over the grid; once results arrive they take the grid's place, and the
  // folder stays loaded underneath.
  useSearchEvents();
  const searchOpen = useSearchStore((state) => state.active);
  const searchFolder = useSearchStore((state) => state.folder);
  const searching = useSearchStore(resultsShown);

  const dirsQuery = useSpecialDirs();
  const allPhotos = useUIStore((state) => state.viewMode === "allPhotos");
  const treeSortKey = useUIStore((state) => state.treeSortKey);
  const treeSortDirection = useUIStore((state) => state.treeSortDirection);
  const groupByFolder = useUIStore((state) => state.groupByFolder);
  const treeSort = useMemo<SortOptions>(
    () => ({ key: treeSortKey, direction: treeSortDirection }),
    [treeSortKey, treeSortDirection],
  );
  const showHidden = false;

  // Refreshing All photos closes the session for one render and opens a new one.
  const treeRefresh = useUIStore((state) => state.treeRefresh);
  const [seenRefresh, setSeenRefresh] = useState(treeRefresh);
  useEffect(() => setSeenRefresh(treeRefresh), [treeRefresh]);
  const tree = useTreeListing(
    currentFolder,
    treeSort,
    groupByFolder,
    showHidden,
    allPhotos && seenRefresh === treeRefresh,
  );

  // `list_folder` would close the tree session, so Folders reads nothing while All photos shows.
  // Its cached listings are marked stale so that returning re-reads them and restarts watching.
  // Marking must not refetch: this runs while the Folders query is still subscribed.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (allPhotos) {
      void queryClient.invalidateQueries({ queryKey: ["folder"], refetchType: "none" });
    }
  }, [allPhotos, queryClient]);
  const listingQuery = useFolderListing(allPhotos ? null : currentFolder, sort, showHidden);

  const listing = listingQuery.data;
  const showVideos = useUIStore((state) => state.showVideos);
  const baseItems = useMemo(() => buildGalleryItems(listing, showVideos), [listing, showVideos]);
  const paths = useMemo(() => imagePaths(baseItems), [baseItems]);
  const metadataQuery = useMetadata(allPhotos ? null : (listing?.path ?? currentFolder), paths);
  const folderMetadata = metadataQuery.data;
  const folderItems = useMemo(
    () => sortGalleryItems(baseItems, sort, folderMetadata),
    [baseItems, sort, folderMetadata],
  );

  // All photos: Rust's order is final, and details are read only for what is on screen.
  const treeItems = useMemo(
    () => buildTreeItems(tree.entries, showVideos),
    [tree.entries, showVideos],
  );
  const treeVersions = useMemo(
    () => new Map(tree.entries.map((entry) => [entry.path, entry.modifiedAtMs])),
    [tree.entries],
  );
  const [visiblePaths, setVisiblePaths] = useState<string[]>([]);
  const wantedPaths = useMemo(() => {
    if (!allPhotos || searching) return [];
    return viewerPath ? [viewerPath, ...visiblePaths] : visiblePaths;
  }, [allPhotos, searching, viewerPath, visiblePaths]);
  const treeMetadata = useVisibleMetadata(wantedPaths, treeVersions);

  const searchAnswer = useSearchStore((state) => state.answer);
  const searchGalleryItems = useMemo(
    () => searchMatches(searchAnswer, showVideos),
    [searchAnswer, showVideos],
  );
  const searchVersions = useMemo(
    () =>
      new Map(
        searchGalleryItems.flatMap((item) =>
          item.kind === "image" ? [[item.entry.path, item.entry.modifiedAtMs] as const] : [],
        ),
      ),
    [searchGalleryItems],
  );
  const searchWanted = useMemo(() => {
    if (!searching) return [];
    return viewerPath ? [viewerPath, ...visiblePaths] : visiblePaths;
  }, [searching, viewerPath, visiblePaths]);
  const searchMetadata = useVisibleMetadata(searchWanted, searchVersions);

  const items = useVisibleFolderItems(
    searching ? searchGalleryItems : allPhotos ? treeItems : folderItems,
  );
  // Masonry needs every photo's shape, so All photos reads them all while it is on.
  const masonry = useUIStore((state) => state.layout === "masonry");
  const treePaths = useMemo(() => imagePaths(treeItems), [treeItems]);
  const aspects = useAspectRatios(
    allPhotos && masonry,
    tree.root ?? currentFolder ?? "",
    treePaths,
    treeVersions,
  );
  const treeShapes = useMemo(
    () => (aspects && aspects.size > 0 ? new Map([...aspects, ...treeMetadata]) : treeMetadata),
    [aspects, treeMetadata],
  );
  const searchPaths = useMemo(() => imagePaths(searchGalleryItems), [searchGalleryItems]);
  const searchAspects = useAspectRatios(
    searching && masonry,
    `search:${searchAnswer?.query ?? ""}`,
    searchPaths,
    searchVersions,
  );
  const searchShapes = useMemo(
    () =>
      searchAspects && searchAspects.size > 0
        ? new Map([...searchAspects, ...searchMetadata])
        : searchMetadata,
    [searchAspects, searchMetadata],
  );
  const metadata = searching ? searchShapes : allPhotos ? treeShapes : folderMetadata;
  const scanning = allPhotos && tree.status === "scanning";
  // While a search is running the rows are partial, so nothing is dropped from the selection.
  const itemsComplete = searching || !allPhotos || tree.status === "ready";

  const viewerImages = useMemo(
    () => items.flatMap((item): FileEntry[] => (item.kind === "image" ? [item.entry] : [])),
    [items],
  );

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const metadataProgress = useMetadataProgress(
    (allPhotos ? tree.root : listing?.path) ?? currentFolder,
  );
  const thumbPending = useThumbProgress();
  const editProgress = useEditProgressEvents();
  const searchWork = useSearchWork();

  const openFolderDialog = useCallback(async () => {
    try {
      const path = await chooseFolder();
      if (path) navigateTo(path);
    } catch {
      // A dismissed or unavailable native dialog leaves the current folder untouched.
    }
  }, [navigateTo]);

  // First run: pick a real XDG place. The persisted folder always wins when present.
  useEffect(() => {
    if (currentFolder) return;
    const dirs = dirsQuery.data;
    if (!dirs) return;

    const initial =
      dirs.pictures ?? dirs.home ?? dirs.desktop ?? dirs.downloads ?? dirs.screenshots ?? null;
    if (initial) initializeFolder(initial);
  }, [currentFolder, dirsQuery.data, initializeFolder]);

  // A folder change or watcher update can remove items; selection never points at a ghost.
  useEffect(() => {
    if (!itemsComplete) return;
    const state = useUIStore.getState();
    const currentItems = itemsRef.current;
    state.pruneSelection(currentItems.map(itemPath));
    const focused = state.focusedPath;
    if (focused && !currentItems.some((item) => itemPath(item) === focused)) {
      state.setFocusedPath(null);
    }
  }, [items, itemsComplete]);

  useAppShortcuts({ items, onOpenFolder: openFolderDialog });
  useLaunchTarget();

  // "Open with" a photo: open it in the viewer once its folder's listing has arrived, so the
  // viewer never briefly reports it missing. If the listing does not contain it, say so.
  const loadedPath = allPhotos
    ? tree.status === "ready"
      ? tree.root
      : null
    : listingQuery.isFetching
      ? null
      : (listing?.path ?? null);
  useEffect(() => {
    if (!pendingOpenPath || !loadedPath) return;
    if (parentPath(pendingOpenPath) !== loadedPath) return;
    const store = useUIStore.getState();
    store.clearPendingOpen();
    if (itemsRef.current.some((item) => itemPath(item) === pendingOpenPath)) {
      store.openViewer(pendingOpenPath);
    } else {
      useToastStore.getState().show({ kind: "error", message: "That photo could not be found." });
    }
  }, [pendingOpenPath, loadedPath, items]);

  const home = dirsQuery.data?.home ?? null;
  const folderError = listingQuery.error
    ? { code: "error", message: errorMessage(listingQuery.error) }
    : null;
  const listingError = allPhotos ? (tree.status === "error" ? tree.error : null) : folderError;
  const shownPath = (allPhotos ? tree.root : listing?.path) ?? currentFolder;

  return (
    <div
      ref={shellRef}
      data-sidebar-open={sidebarOpen}
      // The hover preview floats over the gallery; only the docked panel moves the layout.
      data-sidebar-peek={peekShown}
      data-sidebar-over-titlebar={overTitleBar}
      // Keep the covered grid's geometry so viewing cannot disturb its scroll position.
      data-gallery-sidebar-open={!sidebarCollapsed}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
      className={cn(
        "relative flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground",
        !windowState.maximized && !windowState.fullscreen && "border border-border/80",
      )}
    >
      <Sidebar
        dirs={dirsQuery.data}
        currentFolder={currentFolder}
        onNavigate={navigateTo}
        onOpenFolder={openFolderDialog}
        onHoverChange={setSidebarHover}
      />
      {!sidebarCollapsed && viewerPath === null ? <SidebarResizeHandle /> : null}
      <TitleBar
        onBackToGrid={() => (backToGrid.current ?? useUIStore.getState().closeViewer)()}
        viewerToolsRef={setViewerTools}
        currentFolder={currentFolder}
        home={home}
        maximized={windowState.maximized}
        onOpenFolder={openFolderDialog}
        onSidebarHoverChange={setSidebarHover}
        activity={
          <Activity
            watchError={listingQuery.watchError}
            metadataProgress={metadataProgress}
            thumbPending={thumbPending}
            editProgress={editProgress}
            findingCount={scanning ? Math.max(tree.progress.images, tree.entries.length) : null}
            liveOff={allPhotos && !tree.live}
            skippedCount={allPhotos && tree.status === "ready" ? tree.skippedDirs : 0}
            searchWork={searchWork}
          />
        }
      />

      <div className="relative min-h-0 flex-1">
        {/* The grid stays mounted (and inert) under the viewer so scroll and selection survive. */}
        <div inert={viewerPath !== null} className="flex h-full min-h-0">
          <GalleryFolderMenu path={searching ? null : currentFolder}>
            <main className="app-gallery flex min-w-0 shrink-0 flex-col">
              {allPhotos && !searching && tree.truncated ? (
                <p role="status" className="border-b border-border/60 px-3 py-1.5 text-xs">
                  Showing the first {tree.entries.length.toLocaleString()} photos. Open a subfolder
                  to see the rest.
                </p>
              ) : null}
              <AnimatePresence initial={false}>
                {currentFolder && searchOpen ? (
                  <SearchBar
                    key={searchFolder ?? ""}
                    firstPath={items[0] ? itemPath(items[0]) : null}
                  />
                ) : null}
              </AnimatePresence>
              {currentFolder && searching ? (
                <SearchResultsView
                  items={items}
                  metadata={metadata}
                  onOpenFolder={navigateTo}
                  onOpenFolderDialog={openFolderDialog}
                  onVisiblePathsChange={setVisiblePaths}
                />
              ) : currentFolder ? (
                <GalleryView
                  fixedTopGutter={searchOpen}
                  folderPath={shownPath ?? currentFolder}
                  items={items}
                  metadata={metadata}
                  isLoading={allPhotos ? scanning : listingQuery.isLoading}
                  error={listingError}
                  onRetry={() => {
                    if (allPhotos) useUIStore.getState().refreshTree();
                    else void listingQuery.refetch();
                  }}
                  allPhotos={allPhotos}
                  onVisiblePathsChange={allPhotos ? setVisiblePaths : undefined}
                  onOpenFolder={navigateTo}
                  onOpenFolderDialog={openFolderDialog}
                />
              ) : (
                <Welcome onOpenFolder={openFolderDialog} />
              )}
            </main>
          </GalleryFolderMenu>
        </div>

        {/* Resolve React's lazy boundary before the first click, not just the module import. */}
        <Suspense fallback={null}>
          <ViewerSlot
            backToGridRef={backToGrid}
            path={viewerPath}
            images={viewerImages}
            metadata={metadata}
            toolsSlot={viewerTools}
          />
        </Suspense>
      </div>

      <SelectionPill items={items} />
      <Toaster />
      <FolderActionDialogs />
      <TrashConfirmDialog />
      <DragGhost />
      <Suspense fallback={null}>
        <SettingsDialog />
      </Suspense>
      <AboutDialog />
      <ShortcutsDialog />
      <SetupDialog />
      <CommandPalette
        items={items}
        subfolders={folderItems.flatMap((item) =>
          item.kind === "folder" ? [item.entry.path] : [],
        )}
        dirs={dirsQuery.data}
        onOpenFolder={navigateTo}
        onOpenFolderDialog={openFolderDialog}
      />

      <WindowResizeHandles
        enabled={windowState.resizable && !windowState.maximized && !windowState.fullscreen}
      />
    </div>
  );
}

function Welcome({ onOpenFolder }: { onOpenFolder: () => void }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Images className="size-6" aria-hidden="true" />
      </span>
      <h1 className="text-sm font-medium">Open a folder to start browsing</h1>
      <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
        Kova reads images straight from disk. Nothing is imported or uploaded.
      </p>
      <button
        type="button"
        onClick={onOpenFolder}
        className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/85"
      >
        <FolderOpen className="size-3.5" aria-hidden="true" />
        Open folder
      </button>
    </section>
  );
}
