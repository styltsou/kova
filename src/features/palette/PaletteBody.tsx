import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Command as Cmdk } from "cmdk";
import { Dialog as DialogPrimitive } from "radix-ui";
import { CornerDownLeft, Loader2, Search } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { folderActions, photoActions } from "@/features/grid/actions/item-actions";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { PaletteList } from "@/features/palette/body/PaletteList";
import { usePaletteInput } from "@/features/palette/body/use-palette-input";
import { usePalettePicker } from "@/features/palette/body/use-palette-picker";
import { usePaletteResults } from "@/features/palette/body/use-palette-results";
import { usePaletteSelection } from "@/features/palette/body/use-palette-selection";
import { type Command } from "@/features/palette/commands/types";
import { CARD, MODE_TEXT } from "@/features/palette/constants";
import { usePaletteStore } from "@/features/palette/palette-store";
import { PickerPopover } from "@/features/palette/picker/PickerPopover";
import { pickerTitle } from "@/features/palette/picker/picker-entries";
import { folderName } from "@/features/palette/results/folder-results";
import type { ActiveStep, Row } from "@/features/palette/types";
import { moveInGrid, resultGrid, verticalStep } from "@/features/palette/navigation";
import { ColorPills } from "@/features/search/ColorPills";
import { useSearchStore } from "@/features/search/search-store";
import { useSearchStatus } from "@/features/search/use-search-status";
import { basename, parentPath } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { CommandPaletteProps } from "@/features/palette/types";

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
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<ActiveStep | null>(null);
  const busy = usePaletteStore((state) => state.busy);

  const { selected, setSelected, keyboardNav, setKeyboardNav, highlight } =
    usePaletteSelection(listRef);
  /** The arrows move through the results rather than the words (T6b); typing ends it. */
  const [inResults, setInResults] = useState(false);
  const { mode, changeMode, query, setQuery, colors, words, colorInput } = usePaletteInput({
    inputRef,
    clearStep: () => setStep(null),
    clearSelection: () => {
      setSelected("");
      setInResults(false);
    },
  });
  const searchStatus = useSearchStatus().data;
  const flatteningPaths = useFolderActionStore((state) => state.flatteningPaths);
  const {
    answer,
    typed,
    colored,
    searching,
    folders,
    sections,
    tiles,
    loading,
    needsSetup,
    groups,
    setMissing,
  } = usePaletteResults({
    mode,
    query,
    words,
    colors,
    items,
    subfolders,
    dirs,
    searchStatus,
    flatteningPaths,
    onOpenFolderDialog,
  });

  const then = (action: () => void) => () => {
    close();
    action();
  };

  const {
    picker,
    pickerState,
    pickerOpen,
    pickerRows,
    pickerHighlighted,
    setPickerSelected,
    presence,
    anchor,
    openPicker,
    closePicker,
    choose,
    pickerKey,
  } = usePalettePicker({
    listRef,
    frameRef,
    setStep,
    holdFocus,
    then,
    changeMode,
  });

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
      moveInGrid({
        event,
        mode,
        grid: resultGrid(folders, sections, needsSetup),
        highlighted,
        highlight,
        inResults,
        setInResults,
      })
    ) {
      event.preventDefault();
    }
  };

  /** Down on a pill: back to the field, and on into the results as from the words. */
  const pillsDown = () => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    const grid = resultGrid(folders, sections, needsSetup);
    if (grid.length === 0) return;
    setKeyboardNav(true);
    setInResults(true);
    highlight(verticalStep(grid, highlighted, 1) ?? highlighted);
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
                onDown={pillsDown}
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
              // A click in the field puts the keys back in the words.
              onPointerDown={() => setInResults(false)}
              onKeyDown={(event) => {
                if (mode !== "search" || busy) return;
                // In the results Left and Right move between them, never to the pills.
                if (inResults && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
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
              <PaletteList
                listRef={listRef}
                mode={mode}
                dirs={dirs}
                folders={folders}
                sections={sections}
                loading={loading}
                needsSetup={needsSetup}
                answer={answer}
                typed={typed}
                groups={groups}
                colored={colored}
                step={step}
                nothing={nothing}
                onSelect={select}
                onMenu={openItemMenu}
                onMissing={(path) => setMissing((gone) => new Set(gone).add(path))}
                onBack={() => setStep(null)}
                close={close}
              />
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
