import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Shortcut } from "@/components/ui/kbd";
import { TextInput } from "@/components/shared/text-input";
import { useEditStore } from "@/features/edit/edit-store";
import { videoSupport } from "@/lib/features";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";

interface ShortcutRow {
  label: string;
  /** Space-separated keys, as `Shortcut` draws them. */
  keys: string;
}

interface ShortcutGroup {
  heading: string;
  /** The heading in a build without videos; null leaves the group out. */
  photoOnlyHeading?: string | null;
  rows: ShortcutRow[];
}

/**
 * Every shortcut, grouped the way it is used, from the grid outward: general actions, grid
 * photos and their view, then the contexts opened over the grid (the viewer, video playback,
 * editing last). Columns are assigned per layout below; a plain row-by-row grid put 31 rows
 * on the left against 11 on the right.
 */
const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    heading: "General",
    rows: [
      { label: "Open folder", keys: "Ctrl O" },
      { label: "Find photos", keys: "Ctrl F" },
      { label: "Command palette", keys: "Ctrl K or Ctrl P" },
      { label: "Settings", keys: "Ctrl ," },
      { label: "Keyboard shortcuts", keys: "Ctrl /" },
      { label: "Toggle sidebar", keys: "Ctrl B" },
      { label: "Back", keys: "Alt ←" },
      { label: "Forward", keys: "Alt →" },
      { label: "Refresh", keys: "F5" },
    ],
  },
  {
    heading: "Photos",
    rows: [
      { label: "Open", keys: "Enter" },
      { label: "Toggle selection", keys: "Space" },
      { label: "Select all", keys: "Ctrl A" },
      { label: "Clear selection", keys: "Esc" },
      { label: "Edit", keys: "E" },
      { label: "Rotate right", keys: "R" },
      { label: "Rotate left", keys: "Shift R" },
      { label: "Rename", keys: "F2" },
      { label: "Copy", keys: "Ctrl C" },
      { label: "Duplicate", keys: "Ctrl D" },
      { label: "Paste", keys: "Ctrl V" },
      { label: "Move to Trash", keys: "Delete" },
      { label: "Undo", keys: "Ctrl Z" },
    ],
  },
  {
    heading: "Grid view",
    rows: [
      { label: "Flat view", keys: "Ctrl 1" },
      { label: "Masonry layout", keys: "Ctrl 2" },
      { label: "Zoom in", keys: "Ctrl +" },
      { label: "Zoom out", keys: "Ctrl −" },
      { label: "Reset zoom", keys: "Ctrl 0" },
    ],
  },
  {
    heading: "Photo & video viewer",
    photoOnlyHeading: "Photo viewer",
    rows: [
      { label: "Previous / next photo", keys: "← or →" },
      { label: "Previous / next file", keys: "PgUp or PgDn" },
      { label: "Info panel", keys: "I" },
      { label: "Zoom in", keys: "+" },
      { label: "Zoom out", keys: "−" },
      { label: "Fit", keys: "0" },
      { label: "Close viewer", keys: "Esc or Backspace" },
    ],
  },
  {
    heading: "Video controls",
    photoOnlyHeading: null,
    rows: [
      { label: "Play / pause", keys: "Space or K" },
      { label: "Back 5 seconds", keys: "← or J" },
      { label: "Forward 5 seconds", keys: "→ or L" },
      { label: "Volume", keys: "↑ or ↓" },
      { label: "Mute", keys: "M" },
      { label: "Full screen", keys: "F" },
      { label: "Go to start", keys: "Home" },
    ],
  },
  {
    heading: "Editing",
    rows: [
      { label: "Save", keys: "Ctrl S or Enter" },
      { label: "Save as copy", keys: "Ctrl Shift S" },
      { label: "Cancel", keys: "Esc" },
      { label: "Rotate right", keys: "R" },
      { label: "Rotate left", keys: "Shift R" },
      { label: "Flip horizontal", keys: "M or H" },
      { label: "Flip vertical", keys: "Shift M or V" },
      { label: "Undo edit step", keys: "Ctrl Z" },
      { label: "Redo edit step", keys: "Ctrl Shift Z or Ctrl Y" },
      { label: "Nudge crop", keys: "← → ↑ ↓" },
      { label: "Nudge crop 10 px", keys: "Shift ← → ↑ ↓" },
    ],
  },
];

/** Group indices per column. Two columns split grid from opened contexts; three (wide only) pair them up. */
const TWO_COLUMN_LAYOUT: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4, 5],
];
const THREE_COLUMN_LAYOUT: readonly (readonly number[])[] = [
  [0, 2],
  [1, 3],
  [4, 5],
];

const WIDE_QUERY = "(min-width: 1280px)";

/** Three columns only where the wider dialog fits them: an xl window. */
function useWideColumns(): boolean {
  const [wide, setWide] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(WIDE_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return wide;
}

/** The group's heading in this build, or null when the build has no use for the group. */
function buildHeading(group: ShortcutGroup): string | null {
  return videoSupport() || group.photoOnlyHeading === undefined
    ? group.heading
    : group.photoOnlyHeading;
}

/** "Ctrl K", "ctrl+k" and "ctrlk" are the same search: drop separators, spell arrows out. */
function searchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/←/g, "left")
    .replace(/→/g, "right")
    .replace(/↑/g, "up")
    .replace(/↓/g, "down")
    .replace(/\+/g, "")
    .replace(/\s/g, "");
}

function rowMatches(group: ShortcutGroup, row: ShortcutRow, query: string): boolean {
  const needle = searchText(query);
  if (!needle) {
    // Nothing searchable left (a bare "+", say): fall back to the raw text.
    return (
      query.trim() === "" ||
      `${group.heading} ${row.label} ${row.keys}`.toLowerCase().includes(query.trim().toLowerCase())
    );
  }
  return searchText(`${group.heading} ${row.label} ${row.keys}`).includes(needle);
}

/**
 * The keyboard map in one place. Opened from the main menu, the palette, or Ctrl+/; it layers
 * above the grid, the viewer and edit mode, and owns the keyboard while it is open. The search
 * field takes the focus it opened with, so typing finds a shortcut by action or by keys.
 */
export function ShortcutsDialog() {
  const open = useUIStore((state) => state.shortcutsOpen);
  const setOpen = useUIStore((state) => state.setShortcutsOpen);
  const viewerPath = useUIStore((state) => state.viewerPath);
  const editing = useEditStore((state) => state.session !== null);
  const wide = useWideColumns();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // Context emphasis for the unfiltered list: quiet the groups that do not apply where the
  // dialog was opened, without hiding them. Each surface keeps the ones above it: the grid
  // dims Editing, Photo & video viewer and Video controls; the viewer dims Editing, Grid view
  // and (for a photo) Video controls; editing dims Grid view, Photo & video viewer and Video
  // controls. General and Photos stay full throughout: the palette, Settings, Open folder,
  // Edit, Rotate, Delete and Undo work in the viewer too. Any search text turns the emphasis
  // off, so a deliberate match is never dimmed.
  const viewerIsVideo = viewerPath !== null && /\.(mp4|mov|webm|mkv)$/i.test(viewerPath);
  const dimmedGroups = new Set<string>(
    query !== ""
      ? []
      : editing
        ? ["Grid view", "Photo & video viewer", "Video controls"]
        : viewerPath === null
          ? ["Editing", "Photo & video viewer", "Video controls"]
          : viewerIsVideo
            ? ["Grid view", "Editing"]
            : ["Grid view", "Editing", "Video controls"],
  );

  // Each opening starts unfiltered; the dialog itself unmounts, but this component stays mounted.
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const layout = wide ? THREE_COLUMN_LAYOUT : TWO_COLUMN_LAYOUT;
  const columns = layout
    .map((indices) =>
      indices
        .map((index) => SHORTCUT_GROUPS[index])
        .flatMap((group) => {
          const heading = buildHeading(group);
          if (heading === null) return [];
          const shown = { ...group, heading };
          return {
            heading,
            dimmed: dimmedGroups.has(group.heading),
            rows: group.rows.filter((row) => rowMatches(shown, row, query)),
          };
        })
        .filter((group) => group.rows.length > 0),
    )
    .filter((groups) => groups.length > 0);
  const matchCount = columns.reduce(
    (count, groups) => count + groups.reduce((sum, group) => sum + group.rows.length, 0),
    0,
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        // Anchored at the command palette's place (8vh from the top), not centred: filtering
        // shrinks the list below the header, and a centred dialog would jump up as it did.
        className="top-[8vh] flex max-h-[calc(100vh_-_8vh_-_1.5rem)] w-[min(94vw,44rem)] -translate-y-0 flex-col overflow-hidden xl:w-[min(94vw,62rem)]"
        closeLabel="Close keyboard shortcuts"
        instant
      >
        <header className="shrink-0 px-4 pt-4 pb-3">
          <DialogTitle className="text-[15px]">Keyboard shortcuts</DialogTitle>
          <div className="relative mt-3">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <TextInput
              ref={searchRef}
              type="text"
              value={query}
              autoFocus
              placeholder="Search shortcuts"
              aria-label="Search shortcuts"
              spellCheck={false}
              onChange={(event) => setQuery(event.currentTarget.value)}
              className={cn("pl-9", query !== "" && "pr-9")}
            />
            {query !== "" ? (
              <button
                type="button"
                aria-label="Clear search"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
              >
                <X aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {matchCount > 0 ? (
            <div
              className={cn(
                "grid items-start gap-x-10 gap-y-8 px-4 pb-5",
                wide ? "xl:grid-cols-3" : "sm:grid-cols-2",
              )}
            >
              {columns.map((groups) => (
                <div key={groups[0].heading} className="space-y-6">
                  {groups.map((group) => (
                    <section key={group.heading} className={cn(group.dimmed && "opacity-50")}>
                      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">
                        {group.heading}
                      </h3>
                      <dl className="mt-2.5 space-y-1.5">
                        {group.rows.map((row) => (
                          <div key={row.label} className="flex items-center justify-between gap-4">
                            <dt className="min-w-0 flex-1 text-[13px]">{row.label}</dt>
                            <dd className="w-36 shrink-0 text-right">
                              <Shortcut keys={row.keys} />
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              No shortcuts match “{query}”.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
