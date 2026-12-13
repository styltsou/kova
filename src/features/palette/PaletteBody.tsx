import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Command as Cmdk } from "cmdk";
import { Dialog as DialogPrimitive } from "radix-ui";
import { CornerDownLeft, Loader2, Play, Search } from "lucide-react";
import { Kbd, Shortcut } from "@/components/ui/kbd";
import { folderActions, photoActions } from "@/features/grid/actions/item-actions";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { commandGroups, type Command } from "@/features/palette/commands";
import { usePaletteStore } from "@/features/palette/palette-store";
import { PaletteActionStep } from "@/features/palette/ActionStep";
import { OpenMark } from "@/features/palette/OpenMark";
import {
  CARD,
  MAX_FOLDERS,
  MAX_NAME_PHOTOS,
  MAX_PHOTOS,
  MODE_TEXT,
  PALETTE_NAME_LIMIT,
  PALETTE_PHOTO_LIMIT,
  SKELETON_PHOTOS,
  PICKER_EXIT_MS,
  THEME_OPTIONS,
  TYPE_AHEAD_MS,
  gridClass,
  groupClass,
  iconClass,
  itemClass,
  leadsOn,
} from "@/features/palette/constants";
import type {
  ActiveStep,
  Anchor,
  CommandPaletteProps,
  Mode,
  Picker,
  Row,
} from "@/features/palette/types";
import { moveInGrid } from "@/features/palette/navigation";
import { bestMatch, pickerEntries, pickerTitle } from "@/features/palette/picker/picker-entries";
import { PickerPopover } from "@/features/palette/picker/PickerPopover";
import { usePresence } from "@/features/palette/picker/use-presence";
import { FolderCell } from "@/features/palette/results/FolderCell";
import { folderName, mergeFolders, paletteFolders } from "@/features/palette/results/folder-results";
import { photoSections } from "@/features/palette/results/photo-sections";
import { rankGroups } from "@/features/palette/results/ranking";
import { Thumbnail } from "@/features/palette/results/Thumbnail";
import { ColorPills } from "@/features/search/ColorPills";
import { wordsToSearch } from "@/features/search/color-query";
import { coloredFiles, noColorsNote, useFieldSearch } from "@/features/search/field-search";
import { rankAnswer } from "@/features/search/scoped-search";
import { SearchEmptyState } from "@/features/search/SearchEmptyState";
import { useSearchStore } from "@/features/search/search-store";
import { useColorInput } from "@/features/search/use-color-input";
import { isSearchReady, useSearchStatus } from "@/features/search/use-search-status";
import { basename, formatCount, parentPath } from "@/lib/format";
import { applyTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry } from "@/types/gallery";

export function PaletteBody({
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
  /** Colors typed in the search field, as pills (decided 2026-12-13); the Search tab's only. */
  const [colors, setColors] = useState<string[]>([]);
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
  const currentFolder = useUIStore((state) => state.currentFolder);
  // Words search every searchable folder; the model only once photo search is set up. Colors alone
  // search the open folder and its subfolders (they need no setup); with words, the colors choose
  // among the words' results wherever they are.
  const words = wordsToSearch(query);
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

  const changeMode = (next: Mode) => {
    setMode(next);
    setSelected("");
    // The pills belong to the Search tab: focus on one would be lost with it.
    inputRef.current?.focus();
  };

  const colorInput = useColorInput({
    inputRef,
    text: query,
    colors,
    apply: (text, next) => {
      if (usePaletteStore.getState().busy) return;
      setStep(null);
      setQuery(text);
      setColors(next);
      setSelected("");
    },
  });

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
    } else if (
      moveInGrid({ event, mode, folders, sections, needsSetup, highlighted, highlight })
    ) {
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
                    query === "" && colors.length === 0
                      ? "text-muted-foreground/80"
                      : "text-foreground",
                  )}
                />
              )
            ) : (
              <span className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/70 bg-muted/70 px-2.5 text-[13px] font-medium">
                {text.chip}
              </span>
            )}
            {mode === "search" ? (
              <ColorPills
                ref={colorInput.pillsRef}
                colors={colors}
                onRemove={colorInput.remove}
                onLeave={colorInput.leavePills}
                // The dialog closes itself on Escape.
                onEscape={() => undefined}
              />
            ) : null}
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
                if (mode === "search" && inputRef.current) {
                  // A hex code that is finished becomes a pill.
                  colorInput.change(inputRef.current);
                  return;
                }
                setStep(null);
                setQuery(value);
                setSelected("");
              }}
              onPaste={mode === "search" ? colorInput.paste : undefined}
              onKeyDown={(event) => {
                if (mode !== "search" || busy) return;
                if (event.key === "Enter") {
                  // A code just typed becomes a pill; Enter does not open a result then.
                  if (colorInput.finish(event.currentTarget)) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                } else if (colorInput.key(event)) event.stopPropagation();
              }}
              onBlur={(event) => {
                if (mode === "search" && !busy) colorInput.finish(event.currentTarget);
              }}
              placeholder={mode === "search" && colors.length > 0 ? "" : text.placeholder}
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
                    note={colored ? noColorsNote(answer) : undefined}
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
