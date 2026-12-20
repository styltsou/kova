import { useState } from "react";
import { commandGroups } from "@/features/palette/commands/groups";
import {
  MAX_FOLDERS,
  MAX_NAME_PHOTOS,
  MAX_PHOTOS,
  PALETTE_NAME_LIMIT,
  PALETTE_PHOTO_LIMIT,
} from "@/features/palette/constants";
import { mergeFolders, paletteFolders } from "@/features/palette/results/folder-results";
import { photoSections } from "@/features/palette/results/photo-sections";
import { rankGroups } from "@/features/palette/results/ranking";
import type { Mode } from "@/features/palette/types";
import type { GalleryItem } from "@/features/grid/items";
import { coloredFiles, useFieldSearch } from "@/features/search/field-search";
import { rankAnswer } from "@/features/search/scoped-search";
import { isSearchReady } from "@/features/search/use-search-status";
import { basename, formatCount } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry, type SpecialDirs } from "@/types/gallery";
import type { SearchStatus } from "@/types/search";

/** Everything the list shows for the current words, colors and tab. */
export function usePaletteResults({
  mode,
  query,
  words,
  colors,
  items,
  subfolders,
  dirs,
  searchStatus,
  flatteningPaths,
  onOpenFolderDialog,
}: {
  mode: Mode;
  query: string;
  words: string;
  colors: string[];
  items: GalleryItem[];
  subfolders: string[];
  dirs: SpecialDirs | undefined;
  searchStatus: SearchStatus | undefined;
  flatteningPaths: string[];
  onOpenFolderDialog: () => void;
}) {
  const showVideos = useUIStore((state) => state.showVideos);
  const currentFolder = useUIStore((state) => state.currentFolder);
  const recentPhotos = useUIStore((state) => state.recentPhotos);
  const ready = isSearchReady(searchStatus);

  // Words search every searchable folder; the model only once photo search is set up. Colors alone
  // search the open folder and its subfolders (they need no setup); with words, the colors filter
  // the words' results wherever they are, keeping the words' order.
  const answer = useFieldSearch(words, colors, mode === "search", {
    scope: null,
    colorFolder: currentFolder,
    words: true,
    meaning: ready,
    minMeaningChars: 2,
    nameLimit: PALETTE_NAME_LIMIT,
    photoLimit: PALETTE_PHOTO_LIMIT,
    colorLimit: PALETTE_NAME_LIMIT,
  });
  const colored = mode === "search" && answer !== null && answer.colors.length > 0;

  /** Recent photos whose file is gone (deleted or moved outside Kova): left out. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const typed = words.trim() !== "" || (mode === "search" && colors.length > 0);
  const visible = (photo: FileEntry) =>
    (showVideos || !isVideoKind(photo.kind)) && !missing.has(photo.path);
  // With colors the photos are the ones that have them, best first; folders have no colors.
  const ranked = answer
    ? colored
      ? { folders: [], photos: coloredFiles(answer).filter(visible) }
      : rankAnswer(answer, { names: MAX_NAME_PHOTOS, close: MAX_PHOTOS }, visible)
    : null;
  const colorWaiting = answer?.colored?.coverage.waiting ?? 0;
  const colorNote = colored
    ? [
        // Colors alone look in the open folder only, so say where.
        answer.query === "" && currentFolder !== null
          ? `In ${basename(currentFolder)} and its subfolders`
          : null,
        colorWaiting > 0 ? `Reading colors of ${formatCount(colorWaiting, "photo")}` : null,
      ]
        .filter((part) => part !== null)
        .join(" · ")
    : undefined;
  const searching = answer === null ? typed && mode === "search" : answer.searching;
  const folders =
    mode === "search" && colors.length === 0
      ? mergeFolders(
          paletteFolders(query, subfolders, dirs, MAX_FOLDERS),
          typed ? (ranked?.folders ?? []) : [],
        )
      : [];
  const sections =
    mode === "search"
      ? photoSections({
          typed,
          recent: recentPhotos.filter(visible),
          ranked,
          waiting: answer?.photos?.coverage.waiting ?? 0,
          note: colorNote,
        })
      : [];
  const tiles = sections.flatMap((section) => section.photos);
  // Holds the grid's shape while the first answer is on its way.
  const loading = typed && searching && tiles.length === 0;
  // Setup is for words: colors alone search without it (decided 2026-12-13).
  const colorsOnly = colors.length > 0 && query.trim() === "";
  const needsSetup = mode === "search" && searchStatus !== undefined && !ready && !colorsOnly;
  const groups =
    mode === "actions"
      ? rankGroups(
          commandGroups({ items, searchStatus, flatteningPaths, onOpenFolderDialog }),
          query,
        )
      : [];

  return {
    answer,
    typed,
    colored,
    searching,
    folders,
    sections,
    tiles,
    loading,
    needsSetup,
    groups,
    setMissing,
  };
}
