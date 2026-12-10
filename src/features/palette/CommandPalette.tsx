import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Command as Cmdk, defaultFilter } from "cmdk";
import {
  Check,
  ChevronRight,
  CornerDownLeft,
  Loader2,
  Monitor,
  Moon,
  Pin,
  Play,
  Search,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Kbd, Shortcut } from "@/components/ui/kbd";
import { FOLDER_PATH } from "@/features/grid/folder-path";
import { FolderFace } from "@/features/grid/FolderTile";
import { folderActions, photoActions, type ItemAction } from "@/features/grid/item-actions";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { THUMBNAIL_RETRY_DELAYS_MS } from "@/features/grid/ImageTile";
import type { GalleryItem } from "@/features/grid/items";
import { commandGroups, type Command, type CommandGroup } from "@/features/palette/commands";
import { usePaletteStore } from "@/features/palette/palette-store";
import { PaletteActionStep } from "@/features/palette/ActionStep";
import type { ActionStep } from "@/features/palette/action-step";
import { rankAnswer, useSearch, type Ranked } from "@/features/search/scoped-search";
import { SearchEmptyState } from "@/features/search/SearchEmptyState";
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
import type { NameFolderHit } from "@/types/search";

type Mode = "search" | "actions";
/** A choice that opens beside its row instead of acting at once. */
type PickerKind = "sort" | "theme";
/** What the popover beside a row or a search result holds. */
type Picker =
  | { kind: PickerKind }
  /** A folder's or photo's own actions (Alt+Enter on a search result). */
  | { kind: "item"; title: string; actions: ItemAction[] };

interface PickerRow {
  value: string;
  label: string;
  icon?: LucideIcon;
  current?: boolean;
  destructive?: boolean;
  /** Set apart from the rows before it by a divider. */
  divided?: boolean;
  disabled?: boolean;
  /** Opens a dialog, which then keeps the keyboard. */
  opens?: boolean;
  step?: ActionStep;
  run: () => void;
}

/** Folders and photos share one grid: a row of folders, then up to three rows of photos. */
const COLUMNS = 4;
const MAX_FOLDERS = COLUMNS;
const MAX_PHOTOS = COLUMNS * 3;
/** Photos found by name, per strength (strong, then the rest). */
const MAX_NAME_PHOTOS = COLUMNS * 2;
/** The loading skeleton fills two rows; results can still fill three. */
const SKELETON_PHOTOS = COLUMNS * 2;
/** Asked of each search: enough to fill the rows above once some are left out. */
const PALETTE_NAME_LIMIT = 24;
const PALETTE_PHOTO_LIMIT = MAX_PHOTOS;

/** The two cards (search field, results) are the same raised surface with a glass edge. */
const CARD =
  "relative overflow-hidden rounded-xl text-foreground shadow-[0_8px_16px_-4px_rgb(0_0_0/0.1),0_28px_56px_-12px_rgb(0_0_0/0.28)] ring-1 ring-foreground/10 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_rgb(255_255_255/0.5),inset_0_0_0_1px_rgb(255_255_255/0.25)] dark:shadow-[0_28px_56px_-12px_rgb(0_0_0/0.65)] dark:after:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.08)]";

const MODE_TEXT: Record<Mode, { title: string; chip: string; placeholder: string }> = {
  search: { title: "Search", chip: "", placeholder: "Search folders, or describe a photo…" },
  actions: { title: "Actions", chip: "Actions", placeholder: "Search actions…" },
};

const PICKER_TITLE: Record<PickerKind, string> = { sort: "Sort by", theme: "Change theme" };
/** The popover's width (w-60), for keeping it inside the window. */
const PICKER_WIDTH = 240;
const PICKER_EXIT_MS = 100;
/** A pause longer than this starts the type-ahead afresh. */
const TYPE_AHEAD_MS = 1000;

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
  /** Escape backs out of the current step or picker before closing the palette. */
  const escapeHandler = useRef<() => boolean>(() => false);

  // No open or close animation: it is a keyboard surface, used constantly.
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        {/* Content sits inside the overlay: WebKitGTK would blur a sibling into it. */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-background/55 backdrop-blur-lg">
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              if (escapeHandler.current()) event.preventDefault();
            }}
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
              onEscape={(handler) => {
                escapeHandler.current = handler;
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

interface ActiveStep {
  action: ActionStep;
  value: string;
  source: "command" | "picker";
}

function PaletteBody({
  items,
  subfolders,
  dirs,
  onOpenFolder,
  onOpenFolderDialog,
  close,
  holdFocus,
  onEscape,
}: CommandPaletteProps & {
  close: () => void;
  holdFocus: () => void;
  onEscape: (handler: () => boolean) => void;
}) {
  const [mode, setMode] = useState<Mode>("search");
  const [query, setQuery] = useState("");
  const [step, setStep] = useState<ActiveStep | null>(null);
  const busy = usePaletteStore((state) => state.busy);
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  /** Arrow keys are moving the highlight, so a parked pointer must not take it. */
  const [keyboardNav, setKeyboardNav] = useState(false);
  const searchStatus = useSearchStatus().data;
  const flatteningPaths = useFolderActionStore((state) => state.flatteningPaths);
  const showVideos = useUIStore((state) => state.showVideos);
  const ready = isSearchReady(searchStatus);
  // Across every searchable folder; the model only once photo search is set up.
  const answer = useSearch(query, mode === "search", {
    scope: null,
    nameLimit: PALETTE_NAME_LIMIT,
    photoLimit: PALETTE_PHOTO_LIMIT,
    meaning: ready,
    minMeaningChars: 2,
  });

  const changeMode = (next: Mode) => {
    setMode(next);
    setSelected("");
  };

  /**
   * Sort by and Change theme open a popover beside their row, and Alt+Enter on a search result
   * opens its own actions the same way. It takes the keys while open (typing jumps to the best match
   * without filtering, with no field of its own); what it holds outlives it for the exit motion.
   */
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerState, setPickerState] = useState<Picker>({ kind: "sort" });
  /** Type-ahead: what was typed lately; it lapses after a pause or a move. */
  const pickerQuery = useRef({ text: "", at: 0 });
  const [pickerSelected, setPickerSelected] = useState("");
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const picker = pickerOpen ? pickerState : null;
  const presence = usePresence(pickerOpen, PICKER_EXIT_MS);
  const pickerRows = pickerEntries(pickerState);
  const pickerHighlighted = pickerRows.some((entry) => entry.value === pickerSelected)
    ? pickerSelected
    : (pickerRows[0]?.value ?? "");

  /** `value`: the row or result it opens from (its cmdk value). */
  const openPicker = (next: Picker, value: string) => {
    const frame = frameRef.current?.getBoundingClientRect();
    const row = [...(listRef.current?.querySelectorAll("[cmdk-item]") ?? [])]
      .find((cell) => cell.getAttribute("data-value") === value)
      ?.getBoundingClientRect();
    if (frame && row) {
      setAnchor({
        top: row.top - frame.top,
        right: row.right - frame.left,
        // A tall card anchors by its top corner, as an action row would.
        height: Math.min(row.height, 36),
        frameLeft: frame.left,
        frameTop: frame.top,
      });
    }
    setPickerState(next);
    pickerQuery.current = { text: "", at: 0 };
    // It opens on the current choice, so the theme preview starts as no change.
    setPickerSelected(pickerEntries(next).find((entry) => entry.current)?.value ?? "");
    setPickerOpen(true);
  };
  const closePicker = () => {
    setPickerOpen(false);
    pickerQuery.current = { text: "", at: 0 };
  };
  useEffect(() => {
    onEscape(() => {
      if (step) {
        if (!usePaletteStore.getState().busy) setStep(null);
        return true;
      }
      if (!pickerOpen) return false;
      closePicker();
      return true;
    });
  });
  useLayoutEffect(() => {
    if (!step) inputRef.current?.focus();
  }, [step]);

  const then = (action: () => void) => () => {
    close();
    action();
  };

  const recentPhotos = useUIStore((state) => state.recentPhotos);
  /** Recent photos whose file is gone (deleted or moved outside Kova): left out. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const typed = query.trim() !== "";
  const visible = (photo: FileEntry) =>
    (showVideos || !isVideoKind(photo.kind)) && !missing.has(photo.path);
  const ranked = answer
    ? rankAnswer(answer, { names: MAX_NAME_PHOTOS, close: MAX_PHOTOS }, visible)
    : null;
  const searching = answer === null ? typed && mode === "search" : answer.searching;
  const folders =
    mode === "search"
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
        })
      : [];
  const tiles = sections.flatMap((section) => section.photos);
  // Holds the grid's shape while the first answer is on its way.
  const loading = typed && searching && tiles.length === 0;
  const needsSetup = mode === "search" && searchStatus !== undefined && !ready;
  const groups =
    mode === "actions"
      ? rankGroups(
          commandGroups({ items, searchStatus, flatteningPaths, onOpenFolderDialog }),
          query,
        )
      : [];

  const openPhoto = (path: string) =>
    then(() => {
      useSearchStore.getState().leave(false);
      useUIStore.getState().openTarget(parentPath(path) ?? path, path);
    });
  const runCommand = (command: Command) => () => {
    if (usePaletteStore.getState().busy) return;
    setStep(null);
    if (command.step) {
      setSelected(command.id);
      setStep({ action: command.step, value: command.id, source: "command" });
    } else if (command.picker) openPicker({ kind: command.picker }, command.id);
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
  ];
  const highlighted = rows.some((row) => row.value === selected)
    ? selected
    : (rows[0]?.value ?? "");
  const select = (value: string) => () => {
    if (!usePaletteStore.getState().busy) rows.find((row) => row.value === value)?.run();
  };

  /**
   * The theme list previews the highlighted theme on the page itself. Leaving the list or closing
   * puts back the stored theme, which Enter has just set when it chose one.
   */
  const preview =
    picker?.kind === "theme"
      ? THEME_OPTIONS.find((option) => `theme:${option.value}` === pickerHighlighted)?.value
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

  const choose = (value: string) => {
    if (usePaletteStore.getState().busy) return;
    const row = pickerRows.find((entry) => entry.value === value);
    if (!row || row.disabled) return;
    if (row.step) {
      setPickerSelected(value);
      setStep({ action: row.step, value, source: "picker" });
      return;
    }
    if (row.opens) holdFocus();
    then(row.run)();
  };

  /** A folder's or photo's own actions, as its context menu in the grid offers them. */
  const openItemMenu = (value: string) => {
    setSelected(value);
    if (value.startsWith("folder:")) {
      const path = value.slice("folder:".length);
      const flattening = useFolderActionStore.getState().flatteningPaths.includes(path);
      openPicker(
        {
          kind: "item",
          title: folderName(path, dirs),
          actions: folderActions({ path, name: basename(path) }, flattening),
        },
        value,
      );
    } else if (value.startsWith("photo:")) {
      const photo = tiles.find((tile) => `photo:${tile.path}` === value);
      if (photo) {
        openPicker({ kind: "item", title: photo.name, actions: photoActions(photo) }, value);
      }
    }
  };

  /** Every key goes to the open picker; the field behind it keeps its text. */
  const pickerKey = (event: KeyboardEvent) => {
    const { key } = event;
    if (key === "Escape") return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const typed = pickerQuery.current;
    const lapsed = event.timeStamp - typed.at > TYPE_AHEAD_MS;
    /** Moves the highlight to the best match, if any; the rows stay as they are. */
    const seek = (text: string) => {
      pickerQuery.current = { text, at: event.timeStamp };
      const match = bestMatch(pickerRows, text);
      if (match) setPickerSelected(match);
    };
    if (key.length > 1 && key !== "Backspace") pickerQuery.current = { text: "", at: 0 };
    const at = pickerRows.findIndex((entry) => entry.value === pickerHighlighted);
    const step = (by: number) =>
      setPickerSelected(pickerRows[(at + by + pickerRows.length) % pickerRows.length]?.value ?? "");
    if (key === "ArrowDown") step(1);
    else if (key === "ArrowUp") step(-1);
    else if (key === "Home") setPickerSelected(pickerRows[0]?.value ?? "");
    else if (key === "End") setPickerSelected(pickerRows[pickerRows.length - 1]?.value ?? "");
    else if (key === "Enter" || key === "ArrowRight") {
      if (pickerHighlighted) choose(pickerHighlighted);
    } else if (key === "ArrowLeft") closePicker();
    else if (key === "Backspace") {
      if (typed.text && !lapsed) seek(typed.text.slice(0, -1));
      else closePicker();
    } else if (key === "Tab") {
      closePicker();
      changeMode("search");
    } else if (/^[1-9]$/.test(key)) {
      const entry = pickerRows[Number(key) - 1];
      if (entry) choose(entry.value);
    } else if (key.length === 1) seek((lapsed ? "" : typed.text) + key);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (usePaletteStore.getState().busy) {
      event.preventDefault();
      return;
    }
    if (picker) {
      pickerKey(event);
      return;
    }
    if (event.key.startsWith("Arrow")) setKeyboardNav(true);
    if (event.key === "Enter" && event.altKey) {
      event.preventDefault();
      if (mode === "search") openItemMenu(highlighted);
    } else if (event.key === "Tab") {
      event.preventDefault();
      changeMode(mode === "search" ? "actions" : "search");
    } else if (event.key === "Backspace" && mode === "actions" && query === "") {
      event.preventDefault();
      changeMode("search");
    } else if (moveInGrid(event)) {
      event.preventDefault();
    }
  };

  const text = MODE_TEXT[mode];
  const nothing = rows.length === 0 && !searching && !answer?.error;

  return (
    <>
      <DialogPrimitive.Title className="sr-only">{text.title}</DialogPrimitive.Title>
      <div ref={frameRef} className="relative">
        <Cmdk
          label={text.title}
          shouldFilter={false}
          loop
          value={highlighted}
          onValueChange={(value) => {
            if (!step) setSelected(value);
          }}
          disablePointerSelection={keyboardNav || picker !== null || step !== null}
          onPointerMove={(event) => {
            if (keyboardNav && (event.movementX || event.movementY)) setKeyboardNav(false);
          }}
          onKeyDown={handleKeyDown}
          // Steps back while a picker is open, shrinking toward the row it opened from so the
          // popover stays beside it.
          style={
            anchor
              ? { transformOrigin: `${anchor.right}px ${anchor.top + anchor.height / 2}px` }
              : undefined
          }
          className={cn(
            "flex flex-col gap-2 transition-transform ease-out motion-reduce:transition-none",
            picker ? "scale-[0.97] duration-200" : "duration-150",
          )}
        >
          <div className={cn(CARD, "flex h-14 items-center gap-2.5 bg-background px-4")}>
            {mode === "search" ? (
              // The spinner takes the icon's place while photos are being searched.
              typed && searching ? (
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
              ref={inputRef}
              autoFocus
              value={query}
              maxLength={200}
              readOnly={busy}
              onFocus={() => {
                if (!busy && step) setStep(null);
              }}
              onValueChange={(value) => {
                if (usePaletteStore.getState().busy) return;
                setStep(null);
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
                        onMenu={() => openItemMenu(`folder:${path}`)}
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
                        onContextMenu={(event) => {
                          event.preventDefault();
                          openItemMenu(`photo:${photo.path}`);
                        }}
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
                    <p className="px-2 pt-2 pb-2 text-xs font-medium text-muted-foreground">
                      Photos
                    </p>
                    <div className="grid grid-cols-4 gap-4 px-2 pb-1">
                      {Array.from({ length: SKELETON_PHOTOS }, (_, index) => (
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
                      Set up AI Search
                      <OpenMark />
                    </Cmdk.Item>
                  </Cmdk.Group>
                ) : null}

                {answer?.error && typed ? (
                  <p className="px-3 py-3 text-[13px] text-destructive">
                    Search didn't work: {answer.error.message}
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
                      {group.commands.map((command) => {
                        const active = step?.source === "command" && step.value === command.id;
                        return (
                          <div key={command.id}>
                            {/* Keep cmdk's registration while the row is edited so cancelling
                              restores this command's highlight instead of selecting a sibling. */}
                            <Cmdk.Item
                              value={command.id}
                              aria-hidden={active || undefined}
                              style={active ? { display: "none" } : undefined}
                              onSelect={select(command.id)}
                              className={itemClass}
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
                            {active ? (
                              <PaletteActionStep
                                step={step.action}
                                back={() => setStep(null)}
                                close={close}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </Cmdk.Group>
                  </div>
                ))}

                {nothing && mode === "search" && typed ? (
                  // The same empty state as the folder search (2026-12-10).
                  <SearchEmptyState
                    waiting={answer?.photos?.coverage.waiting ?? 0}
                    titleAs="p"
                    className="px-3 pt-9 pb-10"
                  />
                ) : nothing ? (
                  <p className="px-3 py-10 text-center text-[14px] text-muted-foreground">
                    {mode === "search" ? "No results available." : "Nothing found."}
                  </p>
                ) : null}
              </Cmdk.List>
            </div>

            <div className="flex items-center gap-x-4 px-4 py-2.5 text-xs leading-5 text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Kbd>Tab</Kbd>
                <span>{mode === "search" ? "for actions" : "to search"}</span>
              </span>
              {mode === "search" ? (
                <span className="ml-auto inline-flex items-center gap-1">
                  <Kbd>Alt</Kbd>
                  <Kbd aria-label="Enter">
                    <CornerDownLeft aria-hidden="true" className="size-3" />
                  </Kbd>
                  <span>for options</span>
                </span>
              ) : null}
              <span
                className={cn("inline-flex items-center gap-1", mode !== "search" && "ml-auto")}
              >
                <Kbd aria-label="Enter">
                  <CornerDownLeft aria-hidden="true" className="size-3" />
                </Kbd>
                <span>to select</span>
              </span>
            </div>
          </div>
        </Cmdk>
        {picker ? (
          // The palette behind steps back: a click there closes the picker, not a row.
          <div
            aria-hidden="true"
            className="absolute inset-0"
            onPointerDown={(event) => {
              event.preventDefault();
              if (usePaletteStore.getState().busy) return;
              setStep(null);
              closePicker();
            }}
          />
        ) : null}
        {presence.mounted && anchor ? (
          <PickerPopover
            title={pickerTitle(pickerState)}
            anchor={anchor}
            visible={presence.visible}
            leaving={!pickerOpen}
            rows={pickerRows}
            highlighted={pickerHighlighted}
            onHighlight={(value) => {
              if (!step) setPickerSelected(value);
            }}
            onChoose={choose}
            step={step?.source === "picker" ? step : null}
            onCancel={() => setStep(null)}
            close={close}
          />
        ) : null}
      </div>
    </>
  );
}

interface Anchor {
  /** The row's top, right edge and height, from the palette's top-left corner. */
  top: number;
  right: number;
  height: number;
  /** Where the palette sits in the window, for keeping the popover inside it. */
  frameLeft: number;
  frameTop: number;
}

/** Keeps something mounted for its exit motion; `visible` flips a frame after mounting. */
function usePresence(open: boolean, exitMs: number) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (open) {
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setVisible(true));
      });
      setMounted(true);
      return () => cancelAnimationFrame(frame);
    }
    setVisible(false);
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);
  return { mounted: mounted || open, visible: open && visible };
}

/** A small list beside the row it opened from, numbered for one-key choosing. */
function PickerPopover({
  title,
  anchor,
  visible,
  leaving,
  rows,
  highlighted,
  onHighlight,
  onChoose,
  step,
  onCancel,
  close,
}: {
  title: string;
  anchor: Anchor;
  visible: boolean;
  /** Closed and on its way out: no longer there for the pointer or assistive tech. */
  leaving: boolean;
  rows: PickerRow[];
  highlighted: string;
  onHighlight: (value: string) => void;
  onChoose: (value: string) => void;
  step: ActiveStep | null;
  onCancel: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Starts over the row's chevron button (24px wide, px-3 in from the row's edge) and hides it,
  // so the popover reads as the button opening up.
  const left = Math.min(
    anchor.right - 40,
    window.innerWidth - anchor.frameLeft - PICKER_WIDTH - 12,
  );
  // A little above the row's top, so the two edges don't line up.
  const wantedTop = anchor.top - 3;

  // Kept inside the window once its height is known.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const height = element.offsetHeight;
    const top = Math.max(
      12 - anchor.frameTop,
      Math.min(wantedTop, window.innerHeight - anchor.frameTop - height - 12),
    );
    element.style.top = `${top}px`;
    // Grows out of the chevron button it covers (its centre is 24px in from the row's edge),
    // so it spreads towards the bottom right.
    const buttonX = anchor.right - 24 - left;
    element.style.transformOrigin = `${buttonX}px ${anchor.top + anchor.height / 2 - top}px`;
  });

  const style: CSSProperties = { left, top: wantedTop };
  return (
    <div
      ref={ref}
      role="listbox"
      aria-label={title}
      aria-hidden={leaving || undefined}
      data-visible={visible}
      style={style}
      // Clicks here must leave the keyboard in the palette's field.
      onPointerDown={(event) => event.preventDefault()}
      className={cn(
        CARD,
        "absolute z-10 w-60 bg-popover p-1.5 text-popover-foreground",
        leaving && "pointer-events-none",
        "transition-[opacity,scale] duration-150 ease-out",
        "data-[visible=false]:scale-[0.96] data-[visible=false]:opacity-0 data-[visible=false]:duration-100",
        "motion-reduce:data-[visible=false]:scale-100",
      )}
    >
      <p className="px-2.5 pt-1.5 pb-2 text-[14px] font-medium">{title}</p>
      <div className="mx-1 mb-1 h-px bg-border/60" />
      {rows.map((entry, index) => (
        <div key={entry.value}>
          {entry.divided && index > 0 ? <div className="mx-1 my-1 h-px bg-border/60" /> : null}
          {step?.value === entry.value ? (
            <PaletteActionStep step={step.action} back={onCancel} close={close} compact />
          ) : (
            <div
              role="option"
              aria-selected={entry.value === highlighted}
              aria-disabled={entry.disabled || undefined}
              data-selected={entry.value === highlighted}
              onPointerMove={() => {
                if (entry.value !== highlighted) onHighlight(entry.value);
              }}
              onClick={() => onChoose(entry.value)}
              className={cn(
                "group/item flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[14px] select-none data-[selected=true]:bg-foreground/[0.08]",
                SELECTED_KBD,
                entry.disabled && "cursor-default opacity-50",
              )}
            >
              {entry.icon ? <entry.icon aria-hidden="true" className="size-4 shrink-0" /> : null}
              <span className="truncate">{entry.label}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {entry.current ? <Check aria-label="Current" className="size-4" /> : null}
                {index < 9 ? <Kbd>{index + 1}</Kbd> : null}
              </span>
            </div>
          )}
        </div>
      ))}
      {rows.length === 0 ? (
        <p className="px-2.5 py-3 text-[13px] text-muted-foreground">Nothing found.</p>
      ) : null}
    </div>
  );
}

interface PhotoSection {
  id: string;
  heading: string;
  photos: FileEntry[];
}

/**
 * The Search tab's photos. With nothing typed: recent photos. Typed: the shared ranking (see
 * `rankAnswer`) as one list.
 */
function photoSections({
  typed,
  recent,
  ranked,
  waiting,
}: {
  typed: boolean;
  recent: FileEntry[];
  ranked: Ranked | null;
  waiting: number;
}): PhotoSection[] {
  if (!typed) {
    return recent.length > 0
      ? [{ id: "recent", heading: "Recent photos", photos: recent.slice(0, MAX_PHOTOS) }]
      : [];
  }
  const photos = ranked?.photos ?? [];
  if (photos.length === 0) return [];
  // One list (decided 2026-12-09), without a heading; only a note while photos are still being
  // prepared.
  const heading = waiting > 0 ? `${formatCount(waiting, "photo")} still being prepared` : "";
  return [{ id: "photos", heading, photos }];
}

/** Known folders that match first, then folders found by name across searchable folders. */
function mergeFolders(known: string[], named: NameFolderHit[]): string[] {
  return [...new Set([...known, ...named.map((hit) => hit.path)])].slice(0, MAX_FOLDERS);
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
  onMenu,
}: {
  path: string;
  name: string;
  onSelect: () => void;
  /** Right-click: its own actions, as Alt+Enter opens them. */
  onMenu: () => void;
}) {
  const summary = useFolderSummary(path).data;
  const pinned = useUIStore((state) => state.pinnedFolders.includes(path));
  return (
    <Cmdk.Item
      value={`folder:${path}`}
      onSelect={onSelect}
      aria-label={`Folder ${name}`}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu();
      }}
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

function pickerTitle(picker: Picker) {
  return picker.kind === "item" ? picker.title : PICKER_TITLE[picker.kind];
}

/** The enabled row whose label best matches; the first of equals wins, and blank text matches none. */
function bestMatch(rows: PickerRow[], text: string): string | undefined {
  const search = text.trim();
  if (!search) return undefined;
  let best: { value: string; score: number } | undefined;
  for (const row of rows) {
    if (row.disabled) continue;
    const score = defaultFilter(row.label, search);
    if (score > 0 && (!best || score > best.score)) best = { value: row.value, score };
  }
  return best?.value;
}

function pickerEntries(picker: Picker): PickerRow[] {
  const ui = useUIStore.getState();
  const allPhotos = ui.viewMode === "allPhotos";
  const entries: PickerRow[] =
    picker.kind === "item"
      ? picker.actions.map((action) => ({
          value: `item:${action.id}`,
          label: action.label,
          icon: action.icon,
          destructive: action.destructive,
          divided: action.divided,
          disabled: action.disabled,
          opens: action.opens,
          step: action.step,
          run: action.run,
        }))
      : picker.kind === "theme"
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
              divided: true,
              run: () => {
                const store = useUIStore.getState();
                if (allPhotos) store.toggleTreeSortDirection();
                else store.toggleSortDirection();
              },
            },
          ];
  return entries;
}

/** Whether choosing the command leads to a list or a dialog rather than acting at once. */
const leadsOn = (command: Command) => Boolean(command.step || command.picker || command.opens);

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
/** On the highlighted row, key chips step up so they stay readable over its tint. */
const SELECTED_KBD =
  "data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.13] data-[selected=true]:[&_[data-slot=kbd]]:text-foreground/90 dark:data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.18] dark:data-[selected=true]:[&_[data-slot=kbd]]:text-foreground dark:data-[selected=true]:[&_[data-slot=kbd]]:ring-foreground/[0.06]";

const itemClass = cn(
  "group/item flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[14px] outline-hidden select-none data-[selected=true]:bg-foreground/[0.08]",
  SELECTED_KBD,
);

const iconClass = "size-[18px] shrink-0 text-muted-foreground";
