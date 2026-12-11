import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import { iconButton } from "@/components/shared/title-bar-button";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { getSortOption, SORT_OPTIONS } from "@/lib/sort";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { SortKey } from "@/types/gallery";

function isSortKey(value: string): value is SortKey {
  return value === "name" || value === "dateTaken" || value === "modified" || value === "size";
}

/**
 * The sort control. While search results show it gives way to a fixed "Relevance" label: the
 * results are ranked, not sorted.
 */
export function SortMenu() {
  const viewMode = useUIStore((state) => state.viewMode);
  const allPhotos = viewMode === "allPhotos";
  const sortKey = useUIStore((state) => (allPhotos ? state.treeSortKey : state.sortKey));
  const sortDirection = useUIStore((state) =>
    allPhotos ? state.treeSortDirection : state.sortDirection,
  );
  const setSortKey = useUIStore((state) => (allPhotos ? state.setTreeSortKey : state.setSortKey));
  const toggleSortDirection = useUIStore((state) =>
    allPhotos ? state.toggleTreeSortDirection : state.toggleSortDirection,
  );
  const groupByFolder = useUIStore((state) => state.groupByFolder);
  const setGroupByFolder = useUIStore((state) => state.setGroupByFolder);
  const showingResults = useSearchStore(resultsShown);
  const sortOption = getSortOption(sortKey);
  const directionLabel = sortDirection === "asc" ? "Ascending" : "Descending";
  const DirectionIcon = sortDirection === "asc" ? ArrowUp : ArrowDown;

  return (
    <>
      {showingResults ? (
        <Tip label="Search results are ordered by how well they match">
          <span
            className={cn(
              iconButton,
              "w-auto cursor-default gap-1.5 px-2 text-[13px] hover:bg-transparent",
            )}
          >
            <ArrowUpDown />
            <span className="hidden xl:inline">Relevance</span>
          </span>
        </Tip>
      ) : (
        <>
          <DropdownMenu>
            <Tip label="Sort photos">
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Sort photos: ${sortOption.label}, ${directionLabel}`}
                  className={cn(iconButton, "w-auto gap-1.5 px-2 text-[13px]")}
                >
                  <ArrowUpDown />
                  <span className="hidden xl:inline">{sortOption.label}</span>
                </button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end" className="w-max min-w-56 whitespace-nowrap">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={sortKey}
                onValueChange={(value) => {
                  if (isSortKey(value)) setSortKey(value);
                }}
              >
                {SORT_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value}>
                    {option.label}
                    <span className="ml-auto text-[11px] text-muted-foreground">
                      {option.description}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleSortDirection}>
                <DirectionIcon className="size-3.5 text-muted-foreground" />
                {directionLabel}
              </DropdownMenuItem>
              {allPhotos ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={groupByFolder}
                    onCheckedChange={(checked) => setGroupByFolder(checked === true)}
                  >
                    Group by folder
                  </DropdownMenuCheckboxItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </>
  );
}
