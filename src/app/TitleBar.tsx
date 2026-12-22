import { useRef, type MouseEvent, type ReactNode } from "react";
import { Search } from "lucide-react";
import { HistoryControls } from "@/app/title-bar/HistoryControls";
import { MainMenu } from "@/app/title-bar/MainMenu";
import { SidebarToggle } from "@/app/title-bar/SidebarToggle";
import { SortMenu } from "@/app/title-bar/SortMenu";
import { WindowControls } from "@/app/title-bar/WindowControls";
import { Breadcrumb } from "@/app/title-bar/Breadcrumb";
import { TitleBarButton } from "@/components/shared/title-bar-button";
import { openSearch } from "@/features/search/open-search";
import { useSearchStore } from "@/features/search/search-store";
import { startWindowDrag, toggleMaximizeWindow } from "@/lib/tauri/window";
import { useUIStore } from "@/stores/ui-store";

interface TitleBarProps {
  onBackToGrid: () => void;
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

export function TitleBar({
  onBackToGrid,
  currentFolder,
  home,
  maximized,
  activity,
  onOpenFolder,
  onSidebarHoverChange,
  viewerToolsRef,
}: TitleBarProps) {
  const leadingRef = useRef<HTMLDivElement>(null);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const navigateTo = useUIStore((state) => state.navigateTo);
  const searchOpen = useSearchStore((state) => state.active);
  const settingsOpen = useUIStore((state) => state.settingsOpen);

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
      data-modal-open={settingsOpen || undefined}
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
        <MainMenu
          currentFolder={currentFolder}
          viewerPath={viewerPath}
          onOpenFolder={onOpenFolder}
        />
        <SidebarToggle leadingRef={leadingRef} onHoverChange={onSidebarHoverChange} />
        <HistoryControls />
      </div>

      <div className="flex min-w-0 flex-1 self-stretch items-center overflow-hidden">
        <div className="app-titlebar-breadcrumb flex min-w-0 items-center">
          <Breadcrumb
            folder={currentFolder}
            file={viewerPath}
            home={home}
            onSelect={(path) => {
              // The viewer sits over the folder it came from; its crumb closes the viewer.
              if (viewerPath !== null && path === currentFolder) onBackToGrid();
              else navigateTo(path);
            }}
          />
        </div>
      </div>

      {activity}

      {viewerPath !== null ? (
        // With a photo open the viewer fills this slot with its tools.
        <div ref={viewerToolsRef} className="viewer-chrome mx-1 flex items-center gap-0.5" />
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
          <SortMenu />
        </>
      )}

      <WindowControls maximized={maximized} />
    </header>
  );
}
