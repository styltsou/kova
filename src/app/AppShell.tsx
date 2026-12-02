import { useCallback, useEffect, useMemo, useRef } from "react";
import { FolderOpen, Images } from "lucide-react";
import { Activity } from "@/app/Activity";
import { Sidebar } from "@/app/Sidebar";
import { TitleBar } from "@/app/TitleBar";
import { Toaster } from "@/components/shared/toaster";
import { useToastStore } from "@/features/trash/toast-store";
import { WindowResizeHandles } from "@/components/shared/window-resize-handles";
import { GalleryView } from "@/features/grid/GalleryView";
import { buildGalleryItems, imagePaths, itemPath } from "@/features/grid/items";
import { Viewer } from "@/features/viewer/Viewer";
import { useAppShortcuts } from "@/hooks/use-app-shortcuts";
import { useEditProgressEvents } from "@/hooks/use-edit-progress";
import { useLaunchTarget } from "@/hooks/use-launch-target";
import { useFolderListing, useSpecialDirs } from "@/hooks/use-folder-listing";
import { useMetadata } from "@/hooks/use-metadata";
import { useMetadataProgress, useThumbProgress } from "@/hooks/use-progress-events";
import { useThemeSync } from "@/hooks/use-theme-sync";
import { useWindowState } from "@/hooks/use-window-state";
import { errorMessage } from "@/lib/bindings";
import { parentPath } from "@/lib/format";
import { chooseFolder } from "@/lib/dialog";
import { sortGalleryItems } from "@/lib/sort";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry, SortOptions } from "@/types/gallery";

export function AppShell() {
  useThemeSync();
  const windowState = useWindowState();

  const currentFolder = useUIStore((state) => state.currentFolder);
  const navigateTo = useUIStore((state) => state.navigateTo);
  const initializeFolder = useUIStore((state) => state.initializeFolder);
  const sortKey = useUIStore((state) => state.sortKey);
  const sortDirection = useUIStore((state) => state.sortDirection);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const pendingOpenPath = useUIStore((state) => state.pendingOpenPath);

  const sort = useMemo<SortOptions>(
    () => ({ key: sortKey, direction: sortDirection }),
    [sortKey, sortDirection],
  );

  const dirsQuery = useSpecialDirs();
  const listingQuery = useFolderListing(currentFolder, sort);

  const listing = listingQuery.data;
  const baseItems = useMemo(() => buildGalleryItems(listing), [listing]);
  const paths = useMemo(() => imagePaths(baseItems), [baseItems]);
  const metadataQuery = useMetadata(listing?.path ?? currentFolder, paths);
  const metadata = metadataQuery.data;

  const items = useMemo(
    () => sortGalleryItems(baseItems, sort, metadata),
    [baseItems, sort, metadata],
  );

  const viewerImages = useMemo(
    () => items.flatMap((item): FileEntry[] => (item.kind === "image" ? [item.entry] : [])),
    [items],
  );

  const signature = useMemo(() => items.map(itemPath).join("\u0000"), [items]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const metadataProgress = useMetadataProgress(listing?.path ?? currentFolder);
  const thumbPending = useThumbProgress();
  const editProgress = useEditProgressEvents();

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
    const state = useUIStore.getState();
    const currentItems = itemsRef.current;
    state.pruneSelection(currentItems.map(itemPath));
    if (state.focusedPath && !currentItems.some((item) => itemPath(item) === state.focusedPath)) {
      state.setFocusedPath(null);
    }
  }, [signature]);

  useAppShortcuts({ items, onOpenFolder: openFolderDialog });
  useLaunchTarget();

  // "Open with" a photo: open it in the viewer once its folder's listing has arrived, so the
  // viewer never briefly reports it missing. If the listing does not contain it, say so.
  useEffect(() => {
    if (!pendingOpenPath || !listing || listingQuery.isFetching) return;
    if (parentPath(pendingOpenPath) !== listing.path) return;
    const store = useUIStore.getState();
    store.clearPendingOpen();
    if (listing.images.some((image) => image.path === pendingOpenPath)) {
      store.openViewer(pendingOpenPath);
    } else {
      useToastStore.getState().show({ kind: "error", message: "That photo could not be found." });
    }
  }, [pendingOpenPath, listing, listingQuery.isFetching]);

  const home = dirsQuery.data?.home ?? null;
  const listingError = listingQuery.error
    ? { code: "error", message: errorMessage(listingQuery.error) }
    : null;

  return (
    <div
      className={cn(
        "relative flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground",
        !windowState.maximized && !windowState.fullscreen && "border border-border/80",
      )}
    >
      <TitleBar
        currentFolder={currentFolder}
        home={home}
        maximized={windowState.maximized}
        onOpenFolder={openFolderDialog}
        activity={
          <Activity
            watchError={listingQuery.watchError}
            metadataProgress={metadataProgress}
            thumbPending={thumbPending}
            editProgress={editProgress}
          />
        }
      />

      <div className="relative min-h-0 flex-1">
        {/* The grid stays mounted (and inert) under the viewer so scroll and selection survive. */}
        <div inert={viewerPath !== null} className="flex h-full min-h-0">
          <Sidebar
            dirs={dirsQuery.data}
            currentFolder={currentFolder}
            onNavigate={navigateTo}
            onOpenFolder={openFolderDialog}
          />

          <main className="flex min-w-0 flex-1 flex-col">
            {currentFolder ? (
              <GalleryView
                folderPath={listing?.path ?? currentFolder}
                items={items}
                metadata={metadata}
                isLoading={listingQuery.isLoading}
                error={listingError}
                onRetry={() => void listingQuery.refetch()}
                onOpenFolder={navigateTo}
                onOpenFolderDialog={openFolderDialog}
              />
            ) : (
              <Welcome onOpenFolder={openFolderDialog} />
            )}
          </main>
        </div>

        {viewerPath ? <Viewer path={viewerPath} images={viewerImages} metadata={metadata} /> : null}
      </div>

      <Toaster />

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
        Folio reads images straight from disk. Nothing is imported or uploaded.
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
