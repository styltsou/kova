import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { buildGalleryItems, buildTreeItems, imagePaths } from "@/features/grid/items";
import { useFolderListing, useSpecialDirs } from "@/features/folders/use-folder-listing";
import { useVisibleFolderItems } from "@/features/folders/use-folder-summary";
import { searchMatches } from "@/features/search/results/matches";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { useTreeListing } from "@/features/tree/use-tree-listing";
import { useAspectRatios } from "@/hooks/use-aspect-ratios";
import { useMetadata } from "@/hooks/use-metadata";
import { useVisibleMetadata } from "@/hooks/use-visible-metadata";
import { errorMessage, isApiError } from "@/lib/bindings";
import { sortGalleryItems } from "@/lib/sort";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry, SortOptions } from "@/types/gallery";

/**
 * Everything the gallery shows, whatever its source: the folder's items, All photos, or the
 * search's results, each with its metadata. Also the flags and paths the shell reads from them.
 */
export function useGalleryData() {
  const currentFolder = useUIStore((state) => state.currentFolder);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const allPhotos = useUIStore((state) => state.viewMode === "allPhotos");
  const masonry = useUIStore((state) => state.layout === "masonry");
  const showVideos = useUIStore((state) => state.showVideos);
  const sortKey = useUIStore((state) => state.sortKey);
  const sortDirection = useUIStore((state) => state.sortDirection);
  const treeSortKey = useUIStore((state) => state.treeSortKey);
  const treeSortDirection = useUIStore((state) => state.treeSortDirection);
  const groupByFolder = useUIStore((state) => state.groupByFolder);
  const treeRefresh = useUIStore((state) => state.treeRefresh);

  const searchOpen = useSearchStore((state) => state.active);
  const searchFolder = useSearchStore((state) => state.folder);
  const searching = useSearchStore(resultsShown);
  const searchAnswer = useSearchStore((state) => state.answer);

  const sort = useMemo<SortOptions>(
    () => ({ key: sortKey, direction: sortDirection }),
    [sortKey, sortDirection],
  );
  const treeSort = useMemo<SortOptions>(
    () => ({ key: treeSortKey, direction: treeSortDirection }),
    [treeSortKey, treeSortDirection],
  );
  const showHidden = false;

  const dirsQuery = useSpecialDirs();

  // Refreshing All photos closes the session for one render and opens a new one.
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

  // The listing a pending "Open with" photo must appear in, once it has loaded.
  const loadedPath = allPhotos
    ? tree.status === "ready"
      ? tree.root
      : null
    : listingQuery.isFetching
      ? null
      : (listing?.path ?? null);

  // Keep the backend's code: the gallery tells a folder that is gone or unreadable apart.
  const folderError = listingQuery.error
    ? isApiError(listingQuery.error)
      ? listingQuery.error
      : { code: "internal", message: errorMessage(listingQuery.error) }
    : null;
  const listingError = allPhotos ? (tree.status === "error" ? tree.error : null) : folderError;
  const shownPath = (allPhotos ? tree.root : listing?.path) ?? currentFolder;

  const retry = () => {
    if (allPhotos) useUIStore.getState().refreshTree();
    else void listingQuery.refetch();
  };

  return {
    currentFolder,
    dirs: dirsQuery.data,
    home: dirsQuery.data?.home ?? null,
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
    loading: allPhotos ? scanning : listingQuery.isLoading,
    watchError: listingQuery.watchError,
    progressPath: (allPhotos ? tree.root : listing?.path) ?? currentFolder,
    loadedPath,
    retry,
    setVisiblePaths,
  };
}
