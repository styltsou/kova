import { useRef, type MouseEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  FolderOpen,
  FolderPlus,
  Info,
  Keyboard,
  Maximize2,
  Menu,
  Minus,
  RefreshCw,
  Search,
  Settings,
  Square,
  X,
  ZoomIn,
  ZoomOut,
  LayoutDashboard,
} from "lucide-react";
import { Breadcrumb } from "@/app/Breadcrumb";
import { iconButton, plainIconButton, TitleBarButton } from "@/components/shared/title-bar-button";
import { SidebarToggleIcon } from "@/components/shared/sidebar-toggle-icon";
import { setFlatView, setMasonry } from "@/features/grid/view-options";
import { openSearch } from "@/features/search/open-search";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { basename } from "@/lib/format";
import { Shortcut } from "@/components/ui/kbd";
import { menuKeys, runMenuKey } from "@/components/shared/menu-keys";
import { MenuCheckShortcut } from "@/components/shared/menu-check-shortcut";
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
import {
  closeWindow,
  inNativeShell,
  minimizeWindow,
  startWindowDrag,
  toggleMaximizeWindow,
} from "@/lib/window";
import { steppedThumbnailSize } from "@/features/grid/layout";
import { getSortOption, SORT_OPTIONS } from "@/lib/sort";
import { cn } from "@/lib/utils";
import {
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  useUIStore,
} from "@/stores/ui-store";
import type { SortKey } from "@/types/gallery";

interface TitleBarProps {
  currentFolder: string | null;
  home: string | null;
  maximized: boolean;
  activity: ReactNode;
  onOpenFolder: () => void;
  /** The pointer entered or left the sidebar toggle (the hover preview). */
  onSidebarHoverChange: (hovering: boolean) => void;
  /** Where the viewer puts its own tools while a photo is open. */
  viewerToolsRef: (node: HTMLElement | null) => void;
}

function isSortKey(value: string): value is SortKey {
  return value === "name" || value === "dateTaken" || value === "modified" || value === "size";
}

export function TitleBar({
  currentFolder,
  home,
  maximized,
  activity,
  onOpenFolder,
  onSidebarHoverChange,
  viewerToolsRef,
}: TitleBarProps) {
  const queryClient = useQueryClient();
  const leadingRef = useRef<HTMLDivElement>(null);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const sidebarPeek = useUIStore((state) => state.sidebarPeek);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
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
  const layout = useUIStore((state) => state.layout);
  const showEmptyFolders = useUIStore((state) => state.showEmptyFolders);
  const setShowEmptyFolders = useUIStore((state) => state.setShowEmptyFolders);
  const refreshTree = useUIStore((state) => state.refreshTree);
  const setSettingsOpen = useUIStore((state) => state.setSettingsOpen);
  const setAboutOpen = useUIStore((state) => state.setAboutOpen);
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const resetThumbnailSize = useUIStore((state) => state.resetThumbnailSize);
  const stepGridZoom = useUIStore((state) => state.stepGridZoom);
  const gridWidth = useUIStore((state) => state.gridWidth);
  // A zoom step is one column; it is unavailable when no column count is left in that direction.
  const canZoom = (direction: 1 | -1) =>
    gridWidth > 0
      ? steppedThumbnailSize(
          gridWidth,
          thumbnailSize,
          direction,
          MIN_THUMBNAIL_SIZE,
          MAX_THUMBNAIL_SIZE,
        ) !== null
      : direction === 1
        ? thumbnailSize < MAX_THUMBNAIL_SIZE
        : thumbnailSize > MIN_THUMBNAIL_SIZE;
  const canZoomIn = canZoom(1);
  const canZoomOut = canZoom(-1);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const closeViewer = useUIStore((state) => state.closeViewer);
  const canGoBack = useUIStore((state) => state.historyIndex > 0);
  const canGoForward = useUIStore(
    (state) => state.historyIndex >= 0 && state.historyIndex < state.history.length - 1,
  );
  const goBack = useUIStore((state) => state.goBack);
  const goForward = useUIStore((state) => state.goForward);
  const navigateTo = useUIStore((state) => state.navigateTo);
  const searchOpen = useSearchStore((state) => state.active);
  const showingResults = useSearchStore(resultsShown);

  const sortOption = getSortOption(sortKey);
  const directionLabel = sortDirection === "asc" ? "Ascending" : "Descending";
  const DirectionIcon = sortDirection === "asc" ? ArrowUp : ArrowDown;
  const zoomPercent = Math.round((thumbnailSize / DEFAULT_THUMBNAIL_SIZE) * 100);
  const native = inNativeShell();
  // The peek shows the expanded layout while the pointer is on the toggle or the panel.
  const sidebarShown = (!sidebarCollapsed || sidebarPeek) && viewerPath === null;

  // Dragging the bar moves the window; double-click maximizes. Controls and the portaled
  // menus (whose events still bubble through React) must not start a drag.
  const handleMouseDown = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (event.button !== 0 || target.closest("button, a, input, [data-no-drag]")) return;
    event.preventDefault();
    if (event.detail === 2) void toggleMaximizeWindow();
    else void startWindowDrag();
  };

  return (
    <header
      onMouseDown={handleMouseDown}
      className="app-titlebar relative z-30 flex shrink-0 items-center gap-0.5 pr-1 select-none"
    >
      <div
        aria-hidden="true"
        className="app-titlebar-rule pointer-events-none absolute inset-x-0 bottom-0 border-b border-border/60"
      />
      {/* Menu and toggle stay anchored; history slides to the expanded panel's right edge. */}
      <div
        ref={leadingRef}
        // Above the previewed panel, which covers the rest of the title bar. While the preview
        // shows, these controls count as part of it: the pointer may rest on them without it
        // closing. They never open it themselves; only the toggle does.
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch" && useUIStore.getState().sidebarPeek) {
            onSidebarHoverChange(true);
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch" && useUIStore.getState().sidebarPeek) {
            onSidebarHoverChange(false);
          }
        }}
        className="app-titlebar-leading relative z-30 flex h-full shrink-0 items-center gap-0.5"
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Main menu" className={iconButton}>
              <Menu />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-max min-w-64 whitespace-nowrap"
            onKeyDown={runMenuKey}
          >
            <DropdownMenuItem onSelect={onOpenFolder} data-menu-keys={menuKeys("Ctrl O")}>
              <FolderOpen />
              Open folder…
              <Shortcut keys="Ctrl O" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!currentFolder || viewerPath !== null}
              onSelect={() => {
                if (currentFolder)
                  useFolderActionStore
                    .getState()
                    .open("create", currentFolder, basename(currentFolder));
              }}
            >
              <FolderPlus />
              New folder…
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!currentFolder}
              data-menu-keys={menuKeys("F5")}
              onSelect={() => {
                if (allPhotos) refreshTree();
                else {
                  void queryClient.invalidateQueries({ queryKey: ["folder", currentFolder] });
                  void queryClient.invalidateQueries({ queryKey: ["folder-summary"] });
                }
              }}
            >
              <RefreshCw />
              Refresh
              <Shortcut keys="F5" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              indicator="none"
              checked={layout === "masonry"}
              onCheckedChange={setMasonry}
              data-menu-keys={menuKeys("Ctrl 2")}
            >
              <LayoutDashboard />
              Masonry layout
              <MenuCheckShortcut checked={layout === "masonry"} keys="Ctrl 2" />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              indicator="start"
              checked={viewMode === "allPhotos"}
              disabled={viewerPath !== null}
              onCheckedChange={setFlatView}
              data-menu-keys={menuKeys("Ctrl 1")}
            >
              Flat view
              <Shortcut keys="Ctrl 1" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              indicator="start"
              checked={showEmptyFolders}
              onCheckedChange={setShowEmptyFolders}
            >
              Show empty folders
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center">
              Grid zoom
              <span className="ml-auto tabular-nums" aria-label="Current grid zoom">
                {zoomPercent}%
              </span>
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={!canZoomIn}
              data-menu-keys={menuKeys("Ctrl +")}
              onSelect={(event) => {
                event.preventDefault();
                stepGridZoom(1);
              }}
            >
              <ZoomIn />
              Zoom in
              <Shortcut keys="Ctrl +" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canZoomOut}
              data-menu-keys={menuKeys("Ctrl −")}
              onSelect={(event) => {
                event.preventDefault();
                stepGridZoom(-1);
              }}
            >
              <ZoomOut />
              Zoom out
              <Shortcut keys="Ctrl −" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={thumbnailSize === DEFAULT_THUMBNAIL_SIZE}
              data-menu-keys={menuKeys("Ctrl 0")}
              onSelect={(event) => {
                event.preventDefault();
                resetThumbnailSize();
              }}
            >
              <span className="size-4" aria-hidden="true" />
              Reset zoom
              <Shortcut keys="Ctrl 0" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => setSettingsOpen(true)}
              data-menu-keys={menuKeys("Ctrl ,")}
            >
              <Settings />
              Settings…
              <Shortcut keys="Ctrl ," className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setShortcutsOpen(true)}
              data-menu-keys={menuKeys("Ctrl /")}
            >
              <Keyboard />
              Keyboard shortcuts
              <Shortcut keys="Ctrl /" className="ml-auto pl-4" variant="plain" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setAboutOpen(true)}>
              <Info />
              About Kova
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Tip label="Toggle sidebar" shortcut="Ctrl B">
          <button
            type="button"
            aria-label={
              sidebarCollapsed || viewerPath !== null ? "Expand sidebar" : "Collapse sidebar"
            }
            aria-expanded={sidebarShown}
            aria-controls="app-sidebar"
            onClick={toggleSidebar}
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") onSidebarHoverChange(true);
            }}
            onPointerMove={(event) => {
              if (event.pointerType !== "touch") onSidebarHoverChange(true);
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === "touch") return;
              // Still on the menu or history over the preview: the group above keeps it open.
              const next = event.relatedTarget;
              const staying =
                useUIStore.getState().sidebarPeek &&
                next instanceof Node &&
                leadingRef.current?.contains(next);
              if (!staying) onSidebarHoverChange(false);
            }}
            // Disabled (dimmed, no hover, out of the tab order) while a photo is open: the viewer
            // temporarily hides the sidebar without changing its saved state.
            disabled={viewerPath !== null}
            className={plainIconButton}
          >
            <SidebarToggleIcon expanded={sidebarShown} />
          </button>
        </Tip>

        <div className="app-titlebar-history flex shrink-0 items-center gap-0.5">
          <Tip label="Back" shortcut="Alt ←">
            <button
              type="button"
              aria-label="Back"
              disabled={!canGoBack}
              onClick={goBack}
              className={cn(iconButton, "ml-1")}
            >
              <ArrowLeft />
            </button>
          </Tip>
          <Tip label="Forward" shortcut="Alt →">
            <button
              type="button"
              aria-label="Forward"
              disabled={!canGoForward}
              onClick={goForward}
              className={iconButton}
            >
              <ArrowRight />
            </button>
          </Tip>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 self-stretch items-center overflow-hidden">
        <div className="app-titlebar-breadcrumb flex min-w-0 items-center">
          <Breadcrumb
            folder={currentFolder}
            file={viewerPath}
            home={home}
            onSelect={(path) => {
              // The viewer sits over the folder it came from; its crumb closes the viewer.
              if (viewerPath !== null && path === currentFolder) closeViewer();
              else navigateTo(path);
            }}
          />
        </div>
      </div>

      {activity}

      {viewerPath !== null ? (
        // With a photo open the viewer fills this slot with its tools.
        <div ref={viewerToolsRef} className="mx-1 flex items-center gap-0.5" />
      ) : (
        <>
          <TitleBarButton
            label="Find photos"
            shortcut="Ctrl F"
            pressed={searchOpen}
            keepFocus={searchOpen}
            disabled={!currentFolder}
            onClick={() => {
              if (searchOpen) useSearchStore.getState().leave();
              else void openSearch();
            }}
          >
            <Search />
          </TitleBarButton>
          {/* Results are ranked, not sorted: sort gives way to their order while they show. */}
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
      )}

      {native ? (
        <div className="ml-1 flex items-center gap-0.5 border-l border-border/60 pl-1.5">
          <Tip label="Minimize">
            <button
              type="button"
              aria-label="Minimize"
              onClick={() => void minimizeWindow()}
              className={iconButton}
            >
              <Minus />
            </button>
          </Tip>
          <Tip label={maximized ? "Restore" : "Maximize"}>
            <button
              type="button"
              aria-label={maximized ? "Restore" : "Maximize"}
              onClick={() => void toggleMaximizeWindow()}
              className={iconButton}
            >
              {maximized ? <Square className="size-3!" /> : <Maximize2 className="size-3.5!" />}
            </button>
          </Tip>
          <Tip label="Close" align="end">
            <button
              type="button"
              aria-label="Close"
              onClick={() => void closeWindow()}
              className={cn(iconButton, "hover:bg-destructive hover:text-white")}
            >
              <X />
            </button>
          </Tip>
        </div>
      ) : null}
    </header>
  );
}
