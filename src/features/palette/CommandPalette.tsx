import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Command as Cmdk, defaultFilter } from "cmdk";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  CornerDownLeft,
  Delete,
  Loader2,
  Monitor,
  Moon,
  Pin,
  Play,
  Search,
  Sun,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Kbd, Shortcut } from "@/components/ui/kbd";
import { FOLDER_PATH } from "@/features/grid/folder-path";
import { FolderFace } from "@/features/grid/FolderTile";
import { THUMBNAIL_RETRY_DELAYS_MS } from "@/features/grid/ImageTile";
import type { GalleryItem } from "@/features/grid/items";
import { commandGroups, type Command, type CommandGroup } from "@/features/palette/commands";
import { usePaletteStore } from "@/features/palette/palette-store";
import { usePaletteNames } from "@/features/palette/use-palette-names";
import { usePalettePhotos } from "@/features/palette/use-palette-photos";
import { useSearchStore } from "@/features/search/search-store";
import { isSearchReady, useSearchStatus } from "@/features/search/use-search-status";
import { basename, formatCount, parentPath } from "@/lib/format";
import { useFolderSummary } from "@/hooks/use-folder-summary";
import { places } from "@/lib/places";
import { applyTheme } from "@/lib/theme";
import { SORT_OPTIONS } from "@/lib/sort";
import { BUCKET_SMALL, thumbnailUrl } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry, type SpecialDirs, type ThemeMode } from "@/types/gallery";
import type { NameFileHit, NameFolderHit, SearchHit } from "@/types/search";

type Mode = "search" | "actions" | "sort" | "theme";

/** Folders and photos share one grid: a row of folders, then up to three rows of photos. */
const COLUMNS = 4;
const MAX_FOLDERS = COLUMNS;
const MAX_PHOTOS = COLUMNS * 3;
/** Photos found by name, per strength (strong, then the rest). */
const MAX_NAME_PHOTOS = COLUMNS * 2;

/** The two cards (search field, results) are the same raised surface with a glass edge. */
const CARD =
  "relative overflow-hidden rounded-xl text-foreground shadow-[0_8px_16px_-4px_rgb(0_0_0/0.1),0_28px_56px_-12px_rgb(0_0_0/0.28)] ring-1 ring-foreground/10 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_rgb(255_255_255/0.5),inset_0_0_0_1px_rgb(255_255_255/0.25)] dark:shadow-[0_28px_56px_-12px_rgb(0_0_0/0.65)] dark:after:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.08)]";

const MODE_TEXT: Record<Mode, { title: string; chip: string; placeholder: string }> = {
  search: { title: "Search", chip: "", placeholder: "Search folders, or describe a photo…" },
  actions: { title: "Actions", chip: "Actions", placeholder: "Search actions…" },
  sort: { title: "Sort by", chip: "Sort", placeholder: "Sort by…" },
  theme: { title: "Appearance", chip: "Mode", placeholder: "Light, dark or system…" },
};

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

interface CommandPaletteProps {
  /** What the grid (or viewer) is stepping through. */
  items: GalleryItem[];
  /** The current folder's subfolders, when its listing is loaded. */
  subfolders: string[];
  dirs: SpecialDirs | undefined;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
}

/** Ctrl+K: folders and photos on one tab, app actions on the other. */
export function CommandPalette(props: CommandPaletteProps) {
  const open = usePaletteStore((state) => state.open);
  const setOpen = usePaletteStore((state) => state.setOpen);

  /** The command just run put the keyboard somewhere itself; closing must not take it back. */
  const keepFocus = useRef(false);

  // No open or close animation: it is a keyboard surface, used constantly.
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        {/* Content sits inside the overlay: WebKitGTK would blur a sibling into it. */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-background/55 backdrop-blur-lg">
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              if (keepFocus.current) event.preventDefault();
              keepFocus.current = false;
            }}
            className="fixed top-[8vh] left-1/2 z-50 w-[min(42rem,calc(100%-2rem))] -translate-x-1/2 outline-none"
          >
            <PaletteBody
              {...props}
              close={() => setOpen(false)}
              holdFocus={() => {
                keepFocus.current = true;
              }}
            />
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

interface Row {
  value: string;
  run: () => void;
}

function PaletteBody({
  items,
  subfolders,
  dirs,
  onOpenFolder,
  onOpenFolderDialog,
  close,
  holdFocus,
}: CommandPaletteProps & { close: () => void; holdFocus: () => void }) {
  const [mode, setMode] = useState<Mode>("search");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  /** Arrow keys are moving the highlight, so a parked pointer must not take it. */
  const [keyboardNav, setKeyboardNav] = useState(false);
  const searchStatus = useSearchStatus().data;
  const showVideos = useUIStore((state) => state.showVideos);
  const ready = isSearchReady(searchStatus);
  const photos = usePalettePhotos(query, mode === "search" && ready);
  const names = usePaletteNames(query, mode === "search");

  const changeMode = (next: Mode) => {
    setMode(next);
    setSelected("");
    if (next === "sort" || next === "theme" || mode === "sort" || mode === "theme") setQuery("");
  };

  // A picker opens on its current choice (for the theme, the preview then starts as no change).
  // Set after the list is up: cmdk highlights the first row when the previous list's rows go.
  useEffect(() => {
    if (mode !== "sort" && mode !== "theme") return;
    const current = pickerEntries(mode, "").find((entry) => entry.current);
    if (current) setSelected(current.value);
  }, [mode]);

  const then = (action: () => void) => () => {
    close();
    action();
  };

  const recentPhotos = useUIStore((state) => state.recentPhotos);
  /** Recent photos whose file is gone (deleted or moved outside Kova): left out. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const typed = query.trim() !== "";
  const folders =
    mode === "search"
      ? mergeFolders(
          paletteFolders(query, subfolders, dirs, MAX_FOLDERS),
          typed ? (names.results?.folders ?? []) : [],
        )
      : [];
  const visible = (photo: FileEntry) =>
    (showVideos || !isVideoKind(photo.kind)) && !missing.has(photo.path);
  const sections =
    mode === "search"
      ? photoSections({
          typed,
          recent: recentPhotos.filter(visible),
          named: (names.results?.files ?? []).filter(visible),
          found: (photos.results?.hits ?? []).filter(visible),
          waiting: photos.results?.coverage.waiting ?? 0,
        })
      : [];
  const tiles = sections.flatMap((section) => section.photos);
  // Holds the grid's shape while the first answer is on its way.
  const loading = typed && (photos.searching || names.pending) && tiles.length === 0;
  const needsSetup = mode === "search" && searchStatus !== undefined && !ready;
  const groups =
    mode === "actions"
      ? rankGroups(commandGroups({ items, searchStatus, onOpenFolderDialog }), query)
      : [];
  const pickerRows = mode === "sort" || mode === "theme" ? pickerEntries(mode, query) : [];

  const openPhoto = (path: string) =>
    then(() => {
      useSearchStore.getState().leave(false);
      useUIStore.getState().openTarget(parentPath(path) ?? path, path);
    });
  const runCommand = (command: Command) => () => {
    if (command.picker) changeMode(command.picker);
    else if (command.run) {
      if (command.takesFocus) holdFocus();
      then(command.run)();
    }
  };
  const setUpSearch = then(() => useSearchStore.getState().setSetupOpen(true));

  const rows: Row[] = [
    ...folders.map((path) => ({ value: `folder:${path}`, run: then(() => onOpenFolder(path)) })),
    ...tiles.map((photo) => ({ value: `photo:${photo.path}`, run: openPhoto(photo.path) })),
    ...(needsSetup ? [{ value: "setup", run: setUpSearch }] : []),
    ...groups.flatMap((group) =>
      group.commands.map((command) => ({ value: command.id, run: runCommand(command) })),
    ),
    ...pickerRows.map((entry) => ({ value: entry.value, run: then(entry.run) })),
  ];
  const highlighted = rows.some((row) => row.value === selected)
    ? selected
    : (rows[0]?.value ?? "");
  const select = (value: string) => () => rows.find((row) => row.value === value)?.run();

  /**
   * The theme list previews the highlighted theme on the page itself. Leaving the list or closing
   * puts back the stored theme, which Enter has just set when it chose one.
   */
  const preview =
    mode === "theme"
      ? THEME_OPTIONS.find((option) => `theme:${option.value}` === highlighted)?.value
      : undefined;
  useEffect(() => {
    if (!preview) return;
    applyTheme(preview);
    return () => applyTheme(useUIStore.getState().theme);
  }, [preview]);

  /** cmdk only scrolls for its own arrow handling, so the grid brings its highlight into view. */
  const highlight = (value: string) => {
    setSelected(value);
    const cells = listRef.current?.querySelectorAll("[cmdk-item]") ?? [];
    [...cells]
      .find((cell) => cell.getAttribute("data-value") === value)
      ?.scrollIntoView({ block: "nearest" });
  };

  /**
   * The Search tab is a grid. Up and down keep the column; left and right step through it, but
   * only once the text cursor is at the end, and Left on the first item gives the cursor back.
   */
  const moveInGrid = (event: KeyboardEvent): boolean => {
    if (mode !== "search" || !event.key.startsWith("Arrow")) return false;
    const grid = [
      ...chunk(folders.map((path) => `folder:${path}`)),
      ...sections.flatMap((section) => chunk(section.photos.map((photo) => `photo:${photo.path}`))),
      ...(needsSetup ? [["setup"]] : []),
    ];
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const row = grid.findIndex((cells) => cells.includes(highlighted));
      if (row < 0) return false;
      const column = grid[row]?.indexOf(highlighted) ?? 0;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const target = grid[(row + step + grid.length) % grid.length] ?? [];
      highlight(target[Math.min(column, target.length - 1)] ?? highlighted);
      return true;
    }
    const input = event.target;
    if (input instanceof HTMLInputElement && input.selectionStart !== input.value.length) {
      return false;
    }
    const cells = grid.flat();
    const at = cells.indexOf(highlighted);
    if (event.key === "ArrowLeft") {
      if (at <= 0) return false;
      highlight(cells[at - 1] ?? highlighted);
    } else {
      highlight(cells[at + 1] ?? highlighted);
    }
    return true;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key.startsWith("Arrow")) setKeyboardNav(true);
    if (event.key === "Tab") {
      event.preventDefault();
      changeMode(mode === "search" ? "actions" : "search");
    } else if (event.key === "Backspace" && mode !== "search" && query === "") {
      event.preventDefault();
      changeMode(mode === "actions" ? "search" : "actions");
    } else if (moveInGrid(event)) {
      event.preventDefault();
    }
  };

  const text = MODE_TEXT[mode];
  const nothing =
    rows.length === 0 && !photos.searching && !names.pending && !photos.error && !names.error;

  return (
    <>
      <DialogPrimitive.Title className="sr-only">{text.title}</DialogPrimitive.Title>
      <Cmdk
        label={text.title}
        shouldFilter={false}
        loop
        value={highlighted}
        onValueChange={setSelected}
        disablePointerSelection={keyboardNav}
        onPointerMove={(event) => {
          if (keyboardNav && (event.movementX || event.movementY)) setKeyboardNav(false);
        }}
        onKeyDown={handleKeyDown}
        className="flex flex-col gap-2"
      >
        <div className={cn(CARD, "flex h-14 items-center gap-2.5 bg-background px-4")}>
          {mode === "search" ? (
            // The spinner takes the icon's place while photos are being searched.
            photos.searching ? (
              <Loader2
                aria-label="Searching photos"
                className="size-5 shrink-0 animate-spin text-foreground"
              />
            ) : (
              // Muted while empty, the text's colour once something is typed, as in folder search.
              <Search
                aria-hidden="true"
                className={cn(
                  "size-5 shrink-0 transition-colors duration-150",
                  query === "" ? "text-muted-foreground/80" : "text-foreground",
                )}
              />
            )
          ) : (
            <span className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/70 bg-muted/70 px-2.5 text-[13px] font-medium">
              {text.chip}
            </span>
          )}
          <Cmdk.Input
            autoFocus
            value={query}
            maxLength={200}
            onValueChange={(value) => {
              setQuery(value);
              setSelected("");
            }}
            placeholder={text.placeholder}
            // Lifted 1px: Geist centres its capitals, so lowercase text would sit low next to
            // the icon.
            className="h-full min-w-0 flex-1 -translate-y-px bg-transparent text-[17px] outline-none placeholder:text-muted-foreground"
          />
          <Kbd size="lg">Esc</Kbd>
        </div>

        <div
          className={cn(
            CARD,
            "bg-muted/90 backdrop-blur-[20px] backdrop-saturate-[1.3] dark:bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]",
          )}
        >
          <div className="overflow-hidden rounded-b-xl border-b border-border/70 bg-background">
            <Cmdk.List
              ref={listRef}
              className={cn(
                "scroll-py-12 overflow-y-auto overscroll-contain p-2 [&::-webkit-scrollbar]:hidden",
                mode === "search"
                  ? "max-h-[min(37rem,calc(92vh-13rem))]"
                  : "max-h-[min(30rem,58vh)]",
              )}
            >
              {folders.length > 0 ? (
                <Cmdk.Group
                  heading="Folders"
                  className={cn(groupClass, gridClass, "mb-3 last:mb-0")}
                >
                  {folders.map((path) => (
                    <FolderCell
                      key={path}
                      path={path}
                      name={folderName(path, dirs)}
                      onSelect={select(`folder:${path}`)}
                    />
                  ))}
                </Cmdk.Group>
              ) : null}

              {sections.map((section) => (
                <Cmdk.Group
                  key={section.id}
                  heading={section.heading || undefined}
                  className={cn(groupClass, gridClass, "mb-3 last:mb-0")}
                >
                  {section.photos.map((photo) => (
                    <Cmdk.Item
                      key={photo.path}
                      value={`photo:${photo.path}`}
                      onSelect={select(`photo:${photo.path}`)}
                      aria-label={photo.name}
                      className="relative aspect-square cursor-pointer overflow-hidden rounded-lg bg-muted/60 outline-hidden data-[selected=true]:ring-2 data-[selected=true]:ring-kova-accent data-[selected=true]:ring-offset-2 data-[selected=true]:ring-offset-background"
                    >
                      <Thumbnail
                        photo={photo}
                        onMissing={() => setMissing((gone) => new Set(gone).add(photo.path))}
                      />
                      {isVideoKind(photo.kind) ? (
                        <Play
                          aria-hidden="true"
                          className="absolute right-1.5 bottom-1.5 size-4 fill-white text-white drop-shadow"
                        />
                      ) : null}
                    </Cmdk.Item>
                  ))}
                </Cmdk.Group>
              ))}

              {loading && !needsSetup ? (
                <div aria-hidden="true">
                  <p className="px-2 pt-2 pb-2 text-xs font-medium text-muted-foreground">Photos</p>
                  <div className="grid grid-cols-4 gap-4 px-2 pb-1">
                    {Array.from({ length: MAX_PHOTOS }, (_, index) => (
                      <div
                        key={index}
                        className="aspect-square animate-pulse rounded-lg bg-muted/60"
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              {needsSetup ? (
                <Cmdk.Group heading="Photos" className={groupClass}>
                  <Cmdk.Item value="setup" onSelect={select("setup")} className={itemClass}>
                    <Search aria-hidden="true" className={iconClass} />
                    Set up photo search
                    <OpenMark />
                  </Cmdk.Item>
                </Cmdk.Group>
              ) : null}

              {names.error && typed ? (
                <p className="px-3 py-3 text-[13px] text-destructive">
                  Name search didn't work: {names.error}
                </p>
              ) : null}

              {photos.error ? (
                <p className="px-3 py-3 text-[13px] text-destructive">
                  Photo search didn't work: {photos.error}
                </p>
              ) : null}

              {groups.map((group, index) => (
                <div key={group.heading}>
                  {index > 0 ? <div className="mx-2 my-1.5 h-px bg-border/60" /> : null}
                  <Cmdk.Group
                    heading={
                      <span className="flex min-w-0 items-center justify-between gap-4">
                        <span className="shrink-0">{group.heading}</span>
                        <span className="min-w-0 truncate font-normal text-muted-foreground/70">
                          {group.subject}
                        </span>
                      </span>
                    }
                    className={groupClass}
                  >
                    {group.commands.map((command) => (
                      <Cmdk.Item
                        key={command.id}
                        value={command.id}
                        onSelect={select(command.id)}
                        className={cn(itemClass, command.destructive && "text-destructive")}
                      >
                        <command.icon
                          aria-hidden="true"
                          className={cn(iconClass, "text-current")}
                        />
                        <span className="truncate">{command.label}</span>
                        {command.keys ? (
                          <Shortcut
                            keys={command.keys}
                            className={cn(
                              "ml-auto",
                              // The button takes the keys' place on the highlighted row.
                              leadsOn(command) && "group-data-[selected=true]/item:hidden",
                            )}
                          />
                        ) : null}
                        {leadsOn(command) ? <OpenMark /> : null}
                      </Cmdk.Item>
                    ))}
                  </Cmdk.Group>
                </div>
              ))}

              {pickerRows.length > 0 ? (
                <Cmdk.Group heading={text.title} className={groupClass}>
                  {pickerRows.map((entry) => (
                    <Cmdk.Item
                      key={entry.value}
                      value={entry.value}
                      onSelect={select(entry.value)}
                      className={itemClass}
                    >
                      {entry.icon ? <entry.icon aria-hidden="true" className={iconClass} /> : null}
                      <span className="truncate">{entry.label}</span>
                      {entry.current ? (
                        <Check
                          aria-label="Current"
                          className="ml-auto size-4 text-muted-foreground"
                        />
                      ) : null}
                    </Cmdk.Item>
                  ))}
                </Cmdk.Group>
              ) : null}

              {nothing ? (
                <p className="px-3 py-10 text-center text-[14px] text-muted-foreground">
                  {mode === "search" ? "No results available." : "Nothing found."}
                </p>
              ) : null}
            </Cmdk.List>
          </div>

          <div className="flex items-center gap-x-4 px-4 py-2.5 text-xs leading-5 text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              {mode === "search" || mode === "actions" ? (
                <>
                  <Kbd>Tab</Kbd>
                  <span>{mode === "search" ? "for actions" : "to search"}</span>
                </>
              ) : (
                <>
                  <Kbd aria-label="Backspace">
                    <Delete aria-hidden="true" className="size-3" />
                  </Kbd>
                  <span>back to actions</span>
                </>
              )}
            </span>
            <span className="ml-auto inline-flex items-center gap-1">
              {mode === "search" ? (
                <>
                  <Kbd aria-label="Left arrow">
                    <ArrowLeft aria-hidden="true" className="size-3" />
                  </Kbd>
                  <Kbd aria-label="Right arrow">
                    <ArrowRight aria-hidden="true" className="size-3" />
                  </Kbd>
                </>
              ) : null}
              <Kbd aria-label="Up arrow">
                <ArrowUp aria-hidden="true" className="size-3" />
              </Kbd>
              <Kbd aria-label="Down arrow">
                <ArrowDown aria-hidden="true" className="size-3" />
              </Kbd>
              <span>to navigate</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd aria-label="Enter">
                <CornerDownLeft aria-hidden="true" className="size-3" />
              </Kbd>
              <span>to select</span>
            </span>
          </div>
        </div>
      </Cmdk>
    </>
  );
}

interface PhotoSection {
  id: string;
  heading: string;
  photos: FileEntry[];
}

/**
 * The Search tab's photos (decided 2026-12-08). With nothing typed: recent photos. Typed: names
 * that match strongly (the whole name, its start or a word in it), then photos close in meaning
 * (above the model's floor), then names that only contain the text. When none of those turn up,
 * the few best meaning results are shown as loose matches, so a vague query is not left empty.
 */
function photoSections({
  typed,
  recent,
  named,
  found,
  waiting,
}: {
  typed: boolean;
  recent: FileEntry[];
  named: NameFileHit[];
  found: SearchHit[];
  waiting: number;
}): PhotoSection[] {
  if (!typed) {
    return recent.length > 0
      ? [{ id: "recent", heading: "Recent photos", photos: recent.slice(0, MAX_PHOTOS) }]
      : [];
  }
  const strong = named.filter((hit) => hit.strong).slice(0, MAX_NAME_PHOTOS);
  const weak = named.filter((hit) => !hit.strong).slice(0, MAX_NAME_PHOTOS);
  const byName = new Set([...strong, ...weak].map((hit) => hit.path));
  const close = found.filter((hit) => hit.close && !byName.has(hit.path)).slice(0, MAX_PHOTOS);
  const loose = strong.length + weak.length + close.length === 0 ? found.slice(0, COLUMNS) : [];
  const preparing = waiting > 0 ? `${formatCount(waiting, "photo")} still being prepared` : "";
  // One list in that order (decided 2026-12-09); only loose matches are labelled as such.
  return [
    // No heading for the one list; only a note while photos are still being prepared.
    { id: "photos", heading: preparing, photos: [...strong, ...close, ...weak] },
    {
      id: "loose",
      heading: preparing ? `Loose matches · ${preparing}` : "Loose matches",
      photos: loose,
    },
  ].filter((section) => section.photos.length > 0);
}

/** Known folders that match first, then folders found by name across searchable folders. */
function mergeFolders(known: string[], named: NameFolderHit[]): string[] {
  const strong = named.filter((hit) => hit.strong).map((hit) => hit.path);
  const weak = named.filter((hit) => !hit.strong).map((hit) => hit.path);
  return [...new Set([...known, ...strong, ...weak])].slice(0, MAX_FOLDERS);
}

/** The home folder is "Home", as in the sidebar, not the user's name. */
function folderName(path: string, dirs: SpecialDirs | undefined): string {
  return path === dirs?.home ? "Home" : basename(path);
}

/**
 * One row of folders: pinned then recent (the places when there are neither), or with a query
 * the best name matches among everything known.
 */
function paletteFolders(
  query: string,
  subfolders: string[],
  dirs: SpecialDirs | undefined,
  limit: number,
) {
  const { pinnedFolders, recentFolders, currentFolder } = useUIStore.getState();
  const known = places(dirs).map((place) => place.path);
  const search = query.trim();
  const elsewhere = (paths: Iterable<string>) =>
    [...new Set(paths)].filter((path) => path !== currentFolder);

  if (!search) {
    const mine = elsewhere([...pinnedFolders, ...recentFolders]);
    return (mine.length > 0 ? mine : elsewhere(known)).slice(0, limit);
  }

  return elsewhere([...pinnedFolders, ...subfolders, ...recentFolders, ...known])
    .map((path) => ({ path, score: defaultFilter(folderName(path, dirs), search) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.path);
}

/** A folder card as the grid draws it, with the accent along its outline when highlighted. */
function FolderCell({
  path,
  name,
  onSelect,
}: {
  path: string;
  name: string;
  onSelect: () => void;
}) {
  const summary = useFolderSummary(path).data;
  const pinned = useUIStore((state) => state.pinnedFolders.includes(path));
  return (
    <Cmdk.Item
      value={`folder:${path}`}
      onSelect={onSelect}
      aria-label={`Folder ${name}`}
      className="@container group relative block aspect-square cursor-pointer rounded-tile text-left outline-hidden"
    >
      <FolderFace name={name} summary={summary} tileSize={160} onPrintFailed={() => undefined} />
      <svg
        aria-hidden="true"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 z-30 hidden size-full overflow-visible fill-none stroke-kova-accent stroke-2 group-data-[selected=true]:block"
      >
        <path d={FOLDER_PATH} vectorEffect="non-scaling-stroke" />
      </svg>
      {pinned ? (
        <Pin
          aria-label="Pinned"
          className="absolute top-[16%] right-2 z-30 size-3.5 text-muted-foreground"
        />
      ) : null}
    </Cmdk.Item>
  );
}

/**
 * A photo's thumbnail. Rust can drop a queued one while the grid behind is busy, so it retries
 * as grid tiles do; only a photo that keeps failing is reported as missing.
 */
function Thumbnail({ photo, onMissing }: { photo: FileEntry; onMissing: () => void }) {
  const [retries, setRetries] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const src = thumbnailUrl(photo.path, photo.modifiedAtMs, BUCKET_SMALL);

  return (
    <img
      key={retries}
      src={retries > 0 ? `${src}&retry=${retries}` : src}
      alt=""
      draggable={false}
      onError={() => {
        const delay = THUMBNAIL_RETRY_DELAYS_MS[retries];
        if (delay === undefined) onMissing();
        else timer.current = window.setTimeout(() => setRetries(retries + 1), delay);
      }}
      className="size-full object-cover"
    />
  );
}

function chunk(cells: string[]): string[][] {
  return Array.from({ length: Math.ceil(cells.length / COLUMNS) }, (_, row) =>
    cells.slice(row * COLUMNS, (row + 1) * COLUMNS),
  );
}

/** Without a query, the groups as they are; with one, matching commands, best group first. */
function rankGroups(groups: CommandGroup[], query: string): CommandGroup[] {
  const search = query.trim();
  if (!search) {
    return groups.map((group) => ({
      ...group,
      commands: group.commands.filter((command) => !command.searchOnly),
    }));
  }
  return groups
    .map((group) => {
      const scored = group.commands
        .map((command) => ({
          command,
          score: defaultFilter(command.label, search, command.keywords),
        }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score);
      return {
        group: { ...group, commands: scored.map((entry) => entry.command) },
        best: scored[0]?.score ?? 0,
      };
    })
    .filter((entry) => entry.group.commands.length > 0)
    .sort((a, b) => b.best - a.best)
    .map((entry) => entry.group);
}

function pickerEntries(mode: "sort" | "theme", query: string) {
  const ui = useUIStore.getState();
  const allPhotos = ui.viewMode === "allPhotos";
  const entries =
    mode === "theme"
      ? THEME_OPTIONS.map((option) => ({
          value: `theme:${option.value}`,
          label: option.label,
          icon: option.icon,
          current: ui.theme === option.value,
          run: () => useUIStore.getState().setTheme(option.value),
        }))
      : [
          ...SORT_OPTIONS.map((option) => ({
            value: `sort:${option.value}`,
            label: option.label,
            icon: undefined,
            current: (allPhotos ? ui.treeSortKey : ui.sortKey) === option.value,
            run: () => {
              const store = useUIStore.getState();
              if (allPhotos) store.setTreeSortKey(option.value);
              else store.setSortKey(option.value);
            },
          })),
          {
            value: "sort:direction",
            label: "Reverse the order",
            icon: undefined,
            current: false,
            run: () => {
              const store = useUIStore.getState();
              if (allPhotos) store.toggleTreeSortDirection();
              else store.toggleSortDirection();
            },
          },
        ];
  const search = query.trim();
  return search ? entries.filter((entry) => defaultFilter(entry.label, search) > 0) : entries;
}

/** Whether choosing the command leads to a list or a dialog rather than acting at once. */
const leadsOn = (command: Command) => Boolean(command.picker || command.opens);

/** Shown on the highlighted row only. The row is what's clicked; this marks that more follows. */
function OpenMark() {
  return (
    <span
      aria-hidden="true"
      className="ml-auto hidden size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground group-data-[selected=true]/item:flex"
    >
      <ChevronRight className="size-4" />
    </span>
  );
}

const groupClass =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground";

const gridClass =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-2 [&_[cmdk-group-items]]:grid [&_[cmdk-group-items]]:grid-cols-4 [&_[cmdk-group-items]]:gap-4 [&_[cmdk-group-items]]:px-2 [&_[cmdk-group-items]]:pb-1";

// No transition: a fading row scrolling away from the held highlight reads as a smear.
const itemClass =
  "group/item flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[14px] outline-hidden select-none data-[selected=true]:bg-foreground/[0.08] data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.13] data-[selected=true]:[&_[data-slot=kbd]]:text-foreground/90 dark:data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.18] dark:data-[selected=true]:[&_[data-slot=kbd]]:text-foreground dark:data-[selected=true]:[&_[data-slot=kbd]]:ring-foreground/[0.06]";

const iconClass = "size-[18px] shrink-0 text-muted-foreground";
