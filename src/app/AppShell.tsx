import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { AboutDialog } from "@/app/AboutDialog";
import { Activity } from "@/app/Activity";
import { SelectionPill } from "@/app/SelectionPill";
import { Sidebar } from "@/app/Sidebar";
import { SidebarResizeHandle } from "@/app/SidebarResizeHandle";
import { ShortcutsDialog } from "@/app/ShortcutsDialog";
import { TitleBar } from "@/app/TitleBar";
import { Welcome } from "@/app/Welcome";
import { useAppShortcuts } from "@/app/shortcuts/use-app-shortcuts";
import { useGalleryData } from "@/app/shell/use-gallery-data";
import { useLaunchTarget } from "@/app/shell/use-launch-target";
import { usePendingOpenTarget } from "@/app/shell/use-pending-open";
import { usePrunedSelection } from "@/app/shell/use-pruned-selection";
import { useShellSidebar } from "@/app/shell/use-shell-sidebar";
import { useWindowState } from "@/app/shell/use-window-state";
import { Toaster } from "@/components/shared/toaster";
import { WindowResizeHandles } from "@/components/shared/window-resize-handles";
import { DragGhost } from "@/features/drag/DragGhost";
import { useEditProgressEvents } from "@/features/edit/session/use-edit-progress";
import { FolderActionDialogs } from "@/features/folders/FolderActionDialogs";
import { GalleryFolderMenu } from "@/features/folders/FolderContextMenu";
import { GalleryView } from "@/features/grid/GalleryView";
import { itemPath } from "@/features/grid/items";
import { CommandPalette } from "@/features/palette/CommandPalette";
import { SearchBar } from "@/features/search/bar/SearchBar";
import { SearchResultsView } from "@/features/search/results/SearchResultsView";
import { SetupDialog } from "@/features/search/SetupDialog";
import { useSearchEvents, useSearchWork } from "@/features/search/use-search-status";
import { TrashConfirmDialog } from "@/features/trash/TrashConfirmDialog";
import { useMetadataProgress, useThumbProgress } from "@/hooks/use-progress-events";
import { useThemeSync } from "@/hooks/use-theme-sync";
import { installHoverLifecycle } from "@/lib/hover";
import { chooseFolder } from "@/lib/tauri/dialog";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { CSSProperties } from "react";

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

  const navigateTo = useUIStore((state) => state.navigateTo);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const pendingOpenPath = useUIStore((state) => state.pendingOpenPath);
  const {
    sidebarOpen,
    sidebarCollapsed,
    peekShown,
    overTitleBar,
    sidebarWidth,
    shellRef,
    setSidebarHover,
  } = useShellSidebar();

  // The title bar's slot for the open photo's tools; the viewer renders into it.
  const [viewerTools, setViewerTools] = useState<HTMLElement | null>(null);
  const backToGrid = useRef<(() => void) | null>(null);

  // The search field sits over the grid; once results arrive they take the grid's place, and the
  // folder stays loaded underneath.
  useSearchEvents();
  const {
    currentFolder,
    dirs,
    home,
    searchOpen,
    searchFolder,
    searching,
    allPhotos,
    tree,
    items,
    folderItems,
    metadata,
    viewerImages,
    scanning,
    itemsComplete,
    shownPath,
    listingError,
    loading,
    watchError,
    progressPath,
    loadedPath,
    retry,
    setVisiblePaths,
  } = useGalleryData();

  usePrunedSelection(items, itemsComplete);
  usePendingOpenTarget({ pendingOpenPath, loadedPath, items });

  // First run: pick a real XDG place. The persisted folder always wins when present.
  const initializeFolder = useUIStore((state) => state.initializeFolder);
  useEffect(() => {
    if (currentFolder) return;
    if (!dirs) return;
    const initial =
      dirs.pictures ?? dirs.home ?? dirs.desktop ?? dirs.downloads ?? dirs.screenshots ?? null;
    if (initial) initializeFolder(initial);
  }, [currentFolder, dirs, initializeFolder]);

  const metadataProgress = useMetadataProgress(progressPath);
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

  useAppShortcuts({ items, onOpenFolder: openFolderDialog });
  useLaunchTarget();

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
        dirs={dirs}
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
            watchError={watchError}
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
                  isLoading={loading}
                  error={listingError}
                  onRetry={retry}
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
        dirs={dirs}
        onOpenFolder={navigateTo}
        onOpenFolderDialog={openFolderDialog}
      />

      <WindowResizeHandles
        enabled={windowState.resizable && !windowState.maximized && !windowState.fullscreen}
      />
    </div>
  );
}
