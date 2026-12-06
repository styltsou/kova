import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  ChevronDown,
  CopyPlus,
  FlipHorizontal2,
  FlipVertical2,
  Loader2,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Undo2,
} from "lucide-react";
import {
  ASPECT_PRESETS,
  FULL,
  dragHandle,
  moveRect,
  nudgeRect,
  presetRatio,
  type Handle,
  type Rect,
} from "@/features/edit/crop";
import {
  isDirty,
  outputPixels,
  snapshotOf,
  toPayload,
  useEditStore,
  visualDimensions,
  type EditSession,
  type Snapshot,
} from "@/features/edit/edit-store";
import { cssTransform } from "@/features/edit/transform";
import { saveEditedPhoto } from "@/features/trash/actions";
import { SegmentedControl } from "@/components/shared/segmented-control";
import { Tip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useElementSize } from "@/hooks/use-element-size";
import { FLOATING_GLASS, FLOATING_GLASS_HOVER } from "@/lib/glass";
import { mediaUrl } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry, SaveMode } from "@/types/gallery";

const STAGE_PADDING = 40;
const HANDLE_SIZE = 12;

const HANDLES: { handle: Handle; className: string; cursor: string }[] = [
  { handle: "nw", className: "-left-1.5 -top-1.5", cursor: "cursor-nwse-resize" },
  { handle: "n", className: "left-1/2 -top-1.5 -translate-x-1/2", cursor: "cursor-ns-resize" },
  { handle: "ne", className: "-right-1.5 -top-1.5", cursor: "cursor-nesw-resize" },
  { handle: "e", className: "-right-1.5 top-1/2 -translate-y-1/2", cursor: "cursor-ew-resize" },
  { handle: "se", className: "-bottom-1.5 -right-1.5", cursor: "cursor-nwse-resize" },
  { handle: "s", className: "-bottom-1.5 left-1/2 -translate-x-1/2", cursor: "cursor-ns-resize" },
  { handle: "sw", className: "-bottom-1.5 -left-1.5", cursor: "cursor-nesw-resize" },
  { handle: "w", className: "-left-1.5 top-1/2 -translate-y-1/2", cursor: "cursor-ew-resize" },
];

interface Drag {
  kind: "move" | Handle;
  startX: number;
  startY: number;
  startRect: Rect;
  before: Snapshot;
}

interface EditModeProps {
  entry: FileEntry;
  onExit: () => void;
}

/**
 * Edit mode replaces the viewer's chrome. Everything here previews with CSS and changes nothing
 * on disk until Save or Save as copy; the saved file is produced by Rust from the same
 * `quarterTurns`/`mirrored`/`crop` the preview is drawn from.
 */
export function EditMode({ entry, onExit }: EditModeProps) {
  const session = useEditStore((state) => state.session);
  const store = useEditStore;

  const [measureRef, stage] = useElementSize<HTMLDivElement>();
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);

  // Leaving edit mode for any reason (including the viewer closing) drops the session. In the
  // development build StrictMode unmounts and remounts every component once right away; dropping
  // the session in that rehearsal closed edit mode the moment it opened. So the cleanup waits a
  // microtask, and cancels only if nothing mounted back in the meantime.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        if (store.getState().session?.path === entry.path) store.getState().cancel();
      });
    };
  }, [entry.path, store]);

  const save = useCallback(
    async (mode: SaveMode) => {
      const current = store.getState().session;
      if (!current || current.saving || !isDirty(current) || !outputPixels(current)) return;
      store.getState().setSaving(true);
      const result = await saveEditedPhoto(
        current.path,
        toPayload(current),
        mode,
        current.modifiedAtMs,
      );
      if (result) {
        store.getState().cancel();
        onExit();
      } else {
        store.getState().setSaving(false);
      }
    },
    [onExit, store],
  );

  const cancel = useCallback(() => {
    if (store.getState().session?.saving) return;
    store.getState().cancel();
    onExit();
  }, [onExit, store]);

  // Keyboard: Esc cancels, Enter saves, R / Shift+R rotate, H / V flip, arrows nudge the crop
  // (Shift = 10 px), Ctrl+Z / Ctrl+Shift+Z undo and redo edit steps. Captured and stopped so the
  // viewer and grid never see these keys.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const current = store.getState().session;
      if (!current) return;
      // The Settings dialog (a portal above edit mode) owns the keyboard while it is open.
      if (useUIStore.getState().settingsOpen) return;

      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const claim = () => {
        event.preventDefault();
        event.stopPropagation();
      };

      if (modifier && key === "z") {
        claim();
        if (event.shiftKey) store.getState().redo();
        else store.getState().undo();
        return;
      }
      if (modifier && key === "y") {
        claim();
        store.getState().redo();
        return;
      }
      if (modifier || event.altKey) return;

      switch (event.key) {
        case "Escape":
          claim();
          cancel();
          return;
        case "Enter":
          claim();
          void save("replace");
          return;
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown": {
          claim();
          if (!current.crop) return;
          const step = event.shiftKey ? 10 : 1;
          const { width, height } = visualDimensions(current);
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
          const before = snapshotOf(current);
          store.getState().setCrop(nudgeRect(current.crop, dx, dy, width, height));
          store.getState().commitCrop(before);
          return;
        }
        default:
      }

      if (key === "r") {
        claim();
        store.getState().apply(event.shiftKey ? "rotateCcw" : "rotateCw");
      } else if (key === "h") {
        claim();
        store.getState().apply("flipH");
      } else if (key === "v") {
        claim();
        store.getState().apply("flipV");
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [cancel, save, store]);

  const geometry = useMemo(() => {
    if (!session) return null;
    const visual = visualDimensions(session);
    const room = {
      width: Math.max(stage.width - STAGE_PADDING * 2, 1),
      height: Math.max(stage.height - STAGE_PADDING * 2, 1),
    };
    // Fit the whole image in the stage; never upscale a small one.
    const scale = Math.min(1, room.width / visual.width, room.height / visual.height);
    return { visual, scale, box: { width: visual.width * scale, height: visual.height * scale } };
  }, [session, stage.height, stage.width]);

  if (!session || !geometry) return null;

  const crop: Rect = session.crop ?? FULL;
  const { box, visual, scale } = geometry;
  const ratio = presetRatio(session.aspect, visual.width, visual.height);
  const output = outputPixels(session);
  const dirty = isDirty(session);
  const canSave = dirty && output !== null && !session.saving;

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, kind: Drag["kind"]) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current = {
      kind,
      startX: event.clientX,
      startY: event.clientY,
      startRect: crop,
      before: snapshotOf(session),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active) return;
    const dx = (event.clientX - active.startX) / box.width;
    const dy = (event.clientY - active.startY) / box.height;
    store
      .getState()
      .setCrop(
        active.kind === "move"
          ? moveRect(active.startRect, dx, dy)
          : dragHandle(active.startRect, active.kind, dx, dy, ratio, visual.width, visual.height),
      );
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const now = store.getState().session;
    const moved =
      now?.crop &&
      (now.crop.x !== active.startRect.x ||
        now.crop.y !== active.startRect.y ||
        now.crop.w !== active.startRect.w ||
        now.crop.h !== active.startRect.h);
    if (moved) store.getState().commitCrop(active.before);
  };

  const cropBox = {
    left: crop.x * box.width,
    top: crop.y * box.height,
    width: crop.w * box.width,
    height: crop.h * box.height,
  };

  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-background text-foreground animate-in fade-in duration-200 ease-out motion-reduce:animate-none">
      {/* Optical centring (measured in the native window, 2026-12-07): the word buttons (Reset,
          Cancel, Save) and the undo/redo arrows sat 1-2px low, since lowercase letters and these
          arrows carry their weight below the line's centre. `pb-0.5` and `-translate-y-px`
          lift them 1px; digits and the chevron were already centred and are left alone. */}
      {/* Top: history on the left, the size the crop produces in the middle, the decision on the
          right. Three columns, so the size stays centred and never runs into either side. The
          file's name is already the last segment of the title bar's breadcrumb. */}
      <div className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-3">
        <div
          className={cn(
            FLOATING_GLASS,
            "flex items-center gap-0.5 justify-self-start rounded-full p-1",
          )}
        >
          <ToolButton
            label="Undo edit step"
            shortcut="Ctrl Z"
            disabled={session.past.length === 0}
            onClick={() => store.getState().undo()}
          >
            <Undo2 className="-translate-y-px" />
          </ToolButton>
          <ToolButton
            label="Redo edit step"
            shortcut="Ctrl Shift Z"
            disabled={session.future.length === 0}
            onClick={() => store.getState().redo()}
          >
            <Redo2 className="-translate-y-px" />
          </ToolButton>
          <Divider />
          <button
            type="button"
            onClick={() => store.getState().reset()}
            disabled={!dirty && session.aspect === "free"}
            className="h-8 rounded-full px-3 pb-0.5 text-[13px] text-foreground/75 outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Reset
          </button>
        </div>

        <p
          aria-label="Output size"
          className={cn(
            FLOATING_GLASS,
            "rounded-full px-3.5 py-1.5 text-xs leading-4 font-medium whitespace-nowrap tabular-nums",
            output ? "text-foreground/80" : "text-destructive",
          )}
        >
          {output ? `${output.width} × ${output.height} px` : "Crop is too small"}
        </p>

        <div className="flex items-center gap-2 justify-self-end">
          <button
            type="button"
            onClick={cancel}
            disabled={session.saving}
            className={cn(
              FLOATING_GLASS,
              FLOATING_GLASS_HOVER,
              "inline-flex h-9 items-center rounded-full px-4 pb-0.5 text-[13px] font-medium text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
            )}
          >
            Cancel
          </button>

          {/* One solid pill in two halves: Save, and the menu with Save as copy. No press
              movement; the halves share one height and the divider runs from top to bottom. */}
          <div
            className={cn(
              "flex h-9 items-stretch overflow-hidden rounded-full bg-primary text-primary-foreground shadow-[0_1px_3px_rgb(0_0_0/0.2)]",
              !canSave && "opacity-40",
            )}
          >
            <Tip
              label={dirty ? "Save over the original (it goes to the Trash)" : "No changes to save"}
              shortcut="Enter"
            >
              <button
                type="button"
                onClick={() => void save("replace")}
                disabled={!canSave}
                className="flex items-center gap-1.5 pr-3.5 pb-0.5 pl-4 text-[13px] leading-none font-medium outline-none transition-colors hover:bg-primary-foreground/10 focus-visible:bg-primary-foreground/15 disabled:pointer-events-none"
              >
                {session.saving ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                Save
              </button>
            </Tip>
            <span aria-hidden="true" className="w-px self-stretch bg-primary-foreground/25" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="More save options"
                  disabled={!canSave}
                  // The rounded end takes room on the right, so the chevron sits a touch left of
                  // the half's centre to look centred.
                  className="flex w-9 items-center justify-center pr-1 outline-none transition-colors hover:bg-primary-foreground/10 focus-visible:bg-primary-foreground/15 disabled:pointer-events-none aria-expanded:bg-primary-foreground/10"
                >
                  <ChevronDown className="size-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={6} className="w-72 p-1.5">
                <SaveOption
                  icon={<Save />}
                  title="Save"
                  description="Replaces the original, which goes to the Trash. Ctrl+Z undoes it."
                  onSelect={() => void save("replace")}
                />
                <SaveOption
                  icon={<CopyPlus />}
                  title="Save as copy"
                  description={`Keeps the original and writes ${editedName(entry.name)} beside it.`}
                  onSelect={() => void save("copy")}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div ref={measureRef} className="relative min-h-0 flex-1 select-none overflow-hidden">
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ width: box.width, height: box.height }}
        >
          <img
            src={mediaUrl(entry.path, entry.modifiedAtMs)}
            alt={`Preview of ${entry.name}`}
            draggable={false}
            className="pointer-events-none absolute max-w-none origin-center"
            style={{
              width: session.width * scale,
              height: session.height * scale,
              left: (box.width - session.width * scale) / 2,
              top: (box.height - session.height * scale) / 2,
              transform: cssTransform(session.transform),
            }}
          />

          <Dim box={box} crop={cropBox} />

          <div
            data-testid="crop-frame"
            onPointerDown={(event) => beginDrag(event, "move")}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="absolute cursor-move touch-none outline outline-1 outline-white/90"
            style={cropBox}
          >
            {dragging ? <Thirds /> : null}
            {HANDLES.map(({ handle, className, cursor }) => (
              <span
                key={handle}
                data-handle={handle}
                onPointerDown={(event) => beginDrag(event, handle)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={cn(
                  "absolute touch-none rounded-[3px] bg-white shadow ring-1 ring-black/30",
                  className,
                  cursor,
                )}
                style={{ width: HANDLE_SIZE, height: HANDLE_SIZE }}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Bottom: the crop's aspect presets and the transforms, each on its own surface. Side by
          side on a wide window, stacked on a narrow one. */}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 px-3 pt-1 pb-3">
        <div className={cn(FLOATING_GLASS, "flex items-center rounded-full p-1 text-foreground")}>
          <SegmentedControl
            ariaLabel="Aspect ratio"
            value={session.aspect}
            options={ASPECT_PRESETS}
            onValueChange={(aspect) => store.getState().setAspect(aspect)}
            variant="label"
            shape="pill"
          />
        </div>

        <div className={cn(FLOATING_GLASS, "flex items-center gap-0.5 rounded-full p-1")}>
          <ToolButton
            label="Rotate left"
            shortcut="Shift R"
            onClick={() => store.getState().apply("rotateCcw")}
          >
            <RotateCcw />
          </ToolButton>
          <ToolButton
            label="Rotate right"
            shortcut="R"
            onClick={() => store.getState().apply("rotateCw")}
          >
            <RotateCw />
          </ToolButton>
          <Divider />
          <ToolButton
            label="Flip horizontal"
            shortcut="H"
            onClick={() => store.getState().apply("flipH")}
          >
            <FlipHorizontal2 />
          </ToolButton>
          <ToolButton
            label="Flip vertical"
            shortcut="V"
            onClick={() => store.getState().apply("flipV")}
          >
            <FlipVertical2 />
          </ToolButton>
        </div>
      </div>
    </div>
  );
}

/**
 * Darkens everything outside the crop: one layer over the whole photo with the crop cut out of
 * it (an even-odd polygon). It used to be four rectangles around the crop, and where their
 * antialiased edges met at fractional pixels a faint seam showed along the crop's top and bottom,
 * running across the whole photo.
 */
function Dim({
  box,
  crop,
}: {
  box: { width: number; height: number };
  crop: { left: number; top: number; width: number; height: number };
}) {
  const right = crop.left + crop.width;
  const bottom = crop.top + crop.height;
  const clipPath =
    `polygon(evenodd, 0 0, ${box.width}px 0, ${box.width}px ${box.height}px, 0 ${box.height}px, 0 0, ` +
    `${crop.left}px ${crop.top}px, ${right}px ${crop.top}px, ${right}px ${bottom}px, ` +
    `${crop.left}px ${bottom}px, ${crop.left}px ${crop.top}px)`;
  return (
    <span
      data-testid="crop-dim"
      className="pointer-events-none absolute inset-0 bg-black/55"
      style={{ clipPath }}
    />
  );
}

/** Rule-of-thirds guides, shown only while dragging. */
function Thirds() {
  const line = "absolute bg-white/50";
  return (
    <span data-testid="thirds" className="pointer-events-none absolute inset-0">
      <span className={cn(line, "inset-y-0 left-1/3 w-px")} />
      <span className={cn(line, "inset-y-0 left-2/3 w-px")} />
      <span className={cn(line, "inset-x-0 top-1/3 h-px")} />
      <span className={cn(line, "inset-x-0 top-2/3 h-px")} />
    </span>
  );
}

function ToolButton({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut} side="top">
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className="inline-flex size-8 items-center justify-center rounded-full text-foreground/70 outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4"
      >
        {children}
      </button>
    </Tip>
  );
}

/** A hairline between groups on one glass surface. */
function Divider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-foreground/15" />;
}

/** One entry of the Save menu: an icon, the action, and what it does to the files. */
function SaveOption({
  icon,
  title,
  description,
  onSelect,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="items-start gap-2.5 rounded-md px-2 py-2">
      <span className="mt-0.5 text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] leading-5 font-medium">{title}</span>
        <span className="text-[12px] leading-4 text-muted-foreground">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}

/** `IMG_2.jpg` -> `IMG_2-edited.jpg`, the name Save as copy writes (Rust adds `-2`, … if taken). */
function editedName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}-edited${name.slice(dot)}` : `${name}-edited`;
}

export type { EditSession };
