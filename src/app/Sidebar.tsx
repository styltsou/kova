import * as m from "motion/react-m";
import type { ReactNode } from "react";
import { Download, FileText, FolderOpen, House, Image, Monitor, Pin, Scan, X } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tip } from "@/components/ui/tooltip";
import { useIsDropTarget } from "@/features/drag/drag-store";
import { basename, displayPath } from "@/lib/format";
import { EASE_DRAWER, SIDEBAR_DURATION } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { SpecialDirs } from "@/types/gallery";
import type { LucideIcon } from "lucide-react";

const SIDEBAR_WIDTH = 224;
/** Gap between the title bar and the panel, equal to the grid's top padding. */
const SIDEBAR_INSET = 10;

interface SidebarProps {
  dirs: SpecialDirs | undefined;
  currentFolder: string | null;
  onNavigate: (path: string) => void;
  onOpenFolder: () => void;
}

interface Place {
  path: string;
  label: string;
  icon: LucideIcon;
}

function places(dirs: SpecialDirs | undefined): Place[] {
  if (!dirs) return [];

  return [
    { path: dirs.home, label: "Home", icon: House },
    { path: dirs.pictures, label: "Pictures", icon: Image },
    { path: dirs.screenshots, label: "Screenshots", icon: Scan },
    { path: dirs.documents, label: "Documents", icon: FileText },
    { path: dirs.downloads, label: "Downloads", icon: Download },
    { path: dirs.desktop, label: "Desktop", icon: Monitor },
  ].flatMap((place) => (place.path ? [{ ...place, path: place.path }] : []));
}

function SidebarLink({
  folder,
  active,
  icon: Icon,
  label,
  title,
  shortcut,
  muted,
  onClick,
  onRemove,
  removeLabel,
}: {
  /** The folder this row opens; a dragged photo can be dropped on it. */
  folder?: string;
  active: boolean;
  icon?: LucideIcon;
  label: string;
  title?: string;
  shortcut?: string;
  muted?: boolean;
  onClick: () => void;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const dropTarget = useIsDropTarget(folder ?? "", "sidebar");

  return (
    <div
      className={cn(
        "group/row relative",
        // While a photo is dragged, an invisible strip reaches half the 2px gap (`space-y-0.5`)
        // above and below a folder row, so the rows meet and the pointer never falls between two
        // targets. Nothing visible changes.
        folder !== undefined &&
          "in-data-[photo-drag]:before:absolute in-data-[photo-drag]:before:inset-x-0 in-data-[photo-drag]:before:-inset-y-0.25 in-data-[photo-drag]:before:content-['']",
      )}
      data-drop-folder={folder}
      data-drop-zone={folder === undefined ? undefined : "sidebar"}
      data-drop-active={dropTarget || undefined}
    >
      <Tip label={title ?? label} shortcut={shortcut} side="right">
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          onClick={onClick}
          className={cn(
            "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] leading-none outline-none transition-colors",
            "hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring/60",
            active
              ? "bg-foreground/[0.07] font-medium text-foreground"
              : muted
                ? "text-muted-foreground hover:text-foreground"
                : "text-foreground/80 hover:text-foreground",
            dropTarget && "bg-kova-accent/15 text-foreground ring-2 ring-inset ring-kova-accent",
          )}
        >
          {Icon ? (
            <Icon
              className={cn(
                "size-4 shrink-0",
                active ? "text-kova-accent" : "text-muted-foreground",
              )}
              strokeWidth={1.75}
            />
          ) : null}
          <span className="truncate">{label}</span>
        </button>
      </Tip>
      {onRemove ? (
        <Tip label={removeLabel ?? `Unpin ${label}`} side="right">
          <button
            type="button"
            aria-label={removeLabel ?? `Unpin ${label}`}
            onClick={onRemove}
            className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-foreground/[0.08] hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <X className="size-3" />
          </button>
        </Tip>
      ) : null}
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">{label}</h2>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

export function Sidebar({ dirs, currentFolder, onNavigate, onOpenFolder }: SidebarProps) {
  const collapsed = useUIStore((state) => state.sidebarCollapsed);
  const pinnedFolders = useUIStore((state) => state.pinnedFolders);
  const recentFolders = useUIStore((state) => state.recentFolders);
  const togglePinned = useUIStore((state) => state.togglePinned);
  const removeRecentFolder = useUIStore((state) => state.removeRecentFolder);
  const home = dirs?.home ?? null;

  const placeItems = places(dirs);
  const recent = recentFolders
    .filter((path) => path !== home && !pinnedFolders.includes(path) && path !== currentFolder)
    .slice(0, 5);
  const showRecent = recent.length > 0;

  return (
    <m.aside
      id="app-sidebar"
      aria-label="Sidebar"
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      initial={false}
      animate={{
        width: collapsed ? 0 : SIDEBAR_WIDTH,
        opacity: collapsed ? 0 : 1,
      }}
      transition={{ duration: SIDEBAR_DURATION, ease: EASE_DRAWER }}
      className="shrink-0 overflow-hidden"
    >
      {collapsed ? null : (
        <div className="h-full" style={{ width: SIDEBAR_WIDTH, paddingTop: SIDEBAR_INSET }}>
          {/* Docked to the window's left and bottom edges; only the top-right corner is rounded. */}
          <div
            data-drop-region="sidebar"
            className="flex h-full min-h-0 flex-col overflow-hidden rounded-tr-lg border-t border-r border-sidebar-border/80 bg-sidebar text-sidebar-foreground"
          >
            <ScrollArea className="min-h-0 flex-1">
              <nav aria-label="Library navigation" className="space-y-5 p-2.5">
                <Section label="Places">
                  {placeItems.length === 0 ? (
                    <p className="px-2.5 py-1 text-xs text-muted-foreground">No places found.</p>
                  ) : (
                    placeItems.map((place) => (
                      <SidebarLink
                        key={place.path}
                        folder={place.path}
                        active={currentFolder === place.path}
                        icon={place.icon}
                        label={place.label}
                        title={displayPath(place.path, home)}
                        onClick={() => onNavigate(place.path)}
                      />
                    ))
                  )}
                </Section>

                {pinnedFolders.length > 0 ? (
                  <Section label="Pinned">
                    {pinnedFolders.map((path) => (
                      <SidebarLink
                        key={path}
                        folder={path}
                        active={currentFolder === path}
                        icon={Pin}
                        label={basename(path)}
                        title={displayPath(path, home)}
                        onClick={() => onNavigate(path)}
                        onRemove={() => togglePinned(path)}
                      />
                    ))}
                  </Section>
                ) : null}

                {showRecent ? (
                  <Section label="Recent">
                    {recent.map((path) => (
                      <SidebarLink
                        key={path}
                        folder={path}
                        active={currentFolder === path}
                        label={basename(path)}
                        title={displayPath(path, home)}
                        onClick={() => onNavigate(path)}
                        onRemove={() => removeRecentFolder(path)}
                        removeLabel={`Remove ${basename(path)} from Recent`}
                      />
                    ))}
                  </Section>
                ) : null}

                <Section label="Folders">
                  <SidebarLink
                    active={false}
                    muted
                    icon={FolderOpen}
                    label="Open folder…"
                    title="Open folder"
                    shortcut="Ctrl O"
                    onClick={onOpenFolder}
                  />
                </Section>
              </nav>
            </ScrollArea>
          </div>
        </div>
      )}
    </m.aside>
  );
}
