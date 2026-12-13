import type { MetadataMap } from "@/hooks/use-metadata";
import type { GalleryItem } from "@/features/grid/items";
import { GalleryView } from "@/features/grid/GalleryView";
import { noColorsNote } from "@/features/search/field-search";
import { answerKey } from "@/features/search/results/matches";
import { SearchEmptyState } from "@/features/search/SearchEmptyState";
import { useSearchStore } from "@/features/search/search-store";

interface SearchResultsProps {
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
  onVisiblePathsChange: (paths: string[]) => void;
}

/** The results, in the grid's place: the same tiles, in rank order. */
export function SearchResultsView({
  items,
  metadata,
  onOpenFolder,
  onOpenFolderDialog,
  onVisiblePathsChange,
}: SearchResultsProps) {
  const answer = useSearchStore((state) => state.answer);
  if (!answer) return null;

  if (items.length === 0) {
    return (
      <SearchEmptyState
        waiting={answer.photos?.coverage.waiting ?? 0}
        note={answer.colors.length > 0 ? noColorsNote(answer) : undefined}
        className="flex-1 justify-center px-6 pb-16"
      />
    );
  }

  return (
    <GalleryView
      folderPath={answerKey(answer)}
      items={items}
      metadata={metadata}
      isLoading={false}
      error={null}
      onRetry={() => useSearchStore.getState().refresh()}
      onOpenFolder={onOpenFolder}
      onOpenFolderDialog={onOpenFolderDialog}
      search
      fixedTopGutter
      onVisiblePathsChange={onVisiblePathsChange}
    />
  );
}
