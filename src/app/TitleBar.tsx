import type { MouseEvent, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Images,
  Maximize2,
  Menu,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  RefreshCw,
  Settings,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { SidebarToggleIcon } from "@/components/shared/sidebar-toggle-icon";
import { SegmentedControl } from "@/components/shared/segmented-control";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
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
import { breadcrumbs } from "@/lib/format";
import { getSortOption, SORT_OPTIONS } from "@/lib/sort";
import { cn } from "@/lib/utils";
import {
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  THUMBNAIL_STEP,
  useUIStore,
  type ViewMode,
} from "@/stores/ui-store";
import type { SortKey } from "@/types/gallery";

interface TitleBarProps {
  currentFolder: string | null;
  home: string | null;
  maximized: boolean;
  activity: ReactNode;
  onOpenFolder: () => void;
}

function isSortKey(value: string): value is SortKey {
  return value === "name" || value === "dateTaken" || value === "modified" || value === "size";
}

const VIEW_OPTIONS: Array<{
  value: ViewMode;
  label: string;
  shortcut: string;
  icon: typeof Folder;
}> = [
  { value: "folders", label: "Folders", shortcut: "Ctrl 1", icon: Folder },
  { value: "allPhotos", label: "All photos", shortcut: "Ctrl 2", icon: Images },
];

const plainIconButton = cn(
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors",
  "hover:bg-foreground/[0.07] hover:text-foreground active:bg-foreground/[0.12]",
  "focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35",
  "[&_svg]:size-4",
);
// Open menus highlight their trigger; the sidebar toggle shows its state in its icon instead.
const iconButton = cn(
  plainIconButton,
  "aria-expanded:bg-foreground/[0.07] aria-expanded:text-foreground",
);

export function TitleBar({
  currentFolder,
  home,
  maximized,
  activity,
  onOpenFolder,
}: TitleBarProps) {
  const queryClient = useQueryClient();
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const viewMode = useUIStore((state) => state.viewMode);
  const setViewMode = useUIStore((state) => state.setViewMode);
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
  const setLayout = useUIStore((state) => state.setLayout);
  const refreshTree = useUIStore((state) => state.refreshTree);
  const setSettingsOpen = useUIStore((state) => state.setSettingsOpen);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const setThumbnailSize = useUIStore((state) => state.setThumbnailSize);
  const resetThumbnailSize = useUIStore((state) => state.resetThumbnailSize);
  const pinned = useUIStore(
    (state) => currentFolder !== null && state.pinnedFolders.includes(currentFolder),
  );
  const togglePinned = useUIStore((state) => state.togglePinned);
  const canGoBack = useUIStore((state) => state.historyIndex > 0);
  const canGoForward = useUIStore(
    (state) => state.historyIndex >= 0 && state.historyIndex < state.history.length - 1,
  );
  const goBack = useUIStore((state) => state.goBack);
  const goForward = useUIStore((state) => state.goForward);
  const navigateTo = useUIStore((state) => state.navigateTo);

  const crumbs = currentFolder ? breadcrumbs(currentFolder, home) : [];
  const sortOption = getSortOption(sortKey);
  const directionLabel = sortDirection === "asc" ? "Ascending" : "Descending";
  const DirectionIcon = sortDirection === "asc" ? ArrowUp : ArrowDown;
  const zoomPercent = Math.round((thumbnailSize / DEFAULT_THUMBNAIL_SIZE) * 100);
  const native = inNativeShell();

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
      className="relative z-30 flex h-11 shrink-0 items-center gap-0.5 border-b border-border/60 bg-gradient-to-b from-background to-muted/30 pl-1.5 pr-1 select-none"
    >
      <DropdownMenu>
        <Tip label="Main menu">
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Main menu" className={iconButton}>
              <Menu />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem onSelect={onOpenFolder}>
            <FolderOpen />
            Open folder…
            <DropdownMenuShortcut>Ctrl O</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!currentFolder}
            onSelect={() => {
              if (allPhotos) refreshTree();
              else void queryClient.invalidateQueries({ queryKey: ["folder", currentFolder] });
            }}
          >
            <RefreshCw />
            Refresh
            <DropdownMenuShortcut>F5</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Layout</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={layout}
            onValueChange={(value) => {
              if (value === "grid" || value === "masonry") setLayout(value);
            }}
          >
            <DropdownMenuRadioItem value="grid">Grid</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="masonry">Masonry</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex items-center">
            Grid zoom
            <span className="ml-auto tabular-nums" aria-label="Current grid zoom">
              {zoomPercent}%
            </span>
          </DropdownMenuLabel>
          <DropdownMenuItem
            disabled={thumbnailSize >= MAX_THUMBNAIL_SIZE}
            onSelect={(event) => {
              event.preventDefault();
              setThumbnailSize(thumbnailSize + THUMBNAIL_STEP);
            }}
          >
            <ZoomIn />
            Zoom in
            <DropdownMenuShortcut>Ctrl +</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={thumbnailSize <= MIN_THUMBNAIL_SIZE}
            onSelect={(event) => {
              event.preventDefault();
              setThumbnailSize(thumbnailSize - THUMBNAIL_STEP);
            }}
          >
            <ZoomOut />
            Zoom out
            <DropdownMenuShortcut>Ctrl −</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={thumbnailSize === DEFAULT_THUMBNAIL_SIZE}
            onSelect={(event) => {
              event.preventDefault();
              resetThumbnailSize();
            }}
          >
            <span className="size-4" aria-hidden="true" />
            Reset zoom
            <DropdownMenuShortcut>Ctrl 0</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={toggleSidebar}>
            {sidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            {sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
            <DropdownMenuShortcut>Ctrl B</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
            <Settings />
            Settings…
            <DropdownMenuShortcut>Ctrl ,</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Tip label="Toggle sidebar" shortcut="Ctrl B">
        <button
          type="button"
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!sidebarCollapsed}
          aria-controls="app-sidebar"
          onClick={toggleSidebar}
          className={plainIconButton}
        >
          <SidebarToggleIcon expanded={!sidebarCollapsed} />
        </button>
      </Tip>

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

      <nav aria-label="Breadcrumb" className="ml-1.5 min-w-0">
        <ol className="flex min-w-0 items-center">
          {crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            return (
              <li key={crumb.path} className="flex h-8 min-w-0 items-center">
                {index > 0 ? (
                  // Nudged down 1px: the line box centre sits above lowercase text's centre.
                  <ChevronRight
                    className="size-3 shrink-0 translate-y-px text-muted-foreground/45"
                    aria-hidden="true"
                  />
                ) : null}
                {isLast ? (
                  <Tip label={crumb.path}>
                    <h1
                      id="gallery-heading"
                      aria-current="page"
                      className="truncate px-1.5 text-[13px] leading-8 font-semibold tracking-tight text-foreground"
                    >
                      {crumb.name}
                    </h1>
                  </Tip>
                ) : (
                  <Tip label={crumb.path}>
                    <button
                      type="button"
                      onClick={() => navigateTo(crumb.path)}
                      className="max-w-40 truncate rounded-sm px-1.5 text-[13px] leading-8 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      {crumb.name}
                    </button>
                  </Tip>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {currentFolder ? (
        <Tip label={pinned ? "Unpin folder" : "Pin folder"}>
          <button
            type="button"
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin this folder" : "Pin this folder"}
            onClick={() => togglePinned(currentFolder)}
            className={cn(
              iconButton,
              "size-7 [&_svg]:size-3.5",
              pinned && "text-folio-accent hover:text-folio-accent",
            )}
          >
            <Pin className={cn(pinned && "fill-current")} />
          </button>
        </Tip>
      ) : null}

      <div className="min-w-2 flex-1 self-stretch" />

      {activity}

      <SegmentedControl
        className="mx-1"
        ariaLabel="View"
        value={viewMode}
        options={VIEW_OPTIONS}
        onValueChange={setViewMode}
      />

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
        <DropdownMenuContent align="end" className="w-56">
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
