import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  ChevronDown,
  FlipHorizontal2,
  FlipVertical2,
  Loader2,
  RedoDot,
  RotateCcw,
  RotateCw,
  Undo2,
  X,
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

  // Leaving edit mode for any reason (including the viewer closing) drops the session.
  useEffect(() => {
    return () => {
      if (store.getState().session?.path === entry.path) store.getState().cancel();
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
      <div className="flex h-14 shrink-0 items-center gap-2 px-3">
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              FLOATING_GLASS,
              "inline-flex max-w-full flex-col rounded-2xl px-4 py-1.5 text-foreground",
            )}
          >
            <p className="truncate text-[13px] leading-[18px] font-medium" title={entry.name}>
              {entry.name}
            </p>
            <p className="truncate text-[11px] leading-4 text-muted-foreground">
              Editing · nothing changes until you save
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={cancel}
          disabled={session.saving}
          className={cn(
            FLOATING_GLASS,
            FLOATING_GLASS_HOVER,
            "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
          )}
        >
          <X className="size-4" aria-hidden="true" />
          Cancel
        </button>

        <div className="flex items-center">
          <Tip
            label={dirty ? "Save over the original (it goes to the Trash)" : "No changes to save"}
            shortcut="Enter"
          >
            <button
              type="button"
              onClick={() => void save("replace")}
              disabled={!canSave}
              className="inline-flex h-9 items-center gap-1.5 rounded-l-full bg-primary pr-3.5 pl-4.5 text-[13px] font-medium text-primary-foreground shadow-[0_1px_3px_rgb(0_0_0/0.2)] outline-none hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
            >
              {session.saving ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : null}
              Save
            </button>
          </Tip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More save options"
                disabled={!canSave}
                className="inline-flex h-9 w-8 items-center justify-center rounded-r-full border-l border-primary-foreground/25 bg-primary text-primary-foreground shadow-[0_1px_3px_rgb(0_0_0/0.2)] outline-none hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
              >
                <ChevronDown className="size-4" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuItem onSelect={() => void save("replace")}>
                Save
                <span className="ml-auto text-[11px] text-muted-foreground">replaces original</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void save("copy")}>
                Save as copy
                <span className="ml-auto text-[11px] text-muted-foreground">name-edited</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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

      <div className="flex shrink-0 justify-center px-3 pt-1 pb-3">
        <div
          className={cn(
            FLOATING_GLASS,
            "flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-2xl px-3 py-2 text-foreground",
          )}
        >
          <SegmentedControl
            ariaLabel="Aspect ratio"
            value={session.aspect}
            options={ASPECT_PRESETS}
            onValueChange={(aspect) => store.getState().setAspect(aspect)}
            variant="label"
          />

          <div className="flex items-center gap-0.5">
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

          <div className="flex items-center gap-0.5">
            <ToolButton
              label="Undo edit step"
              shortcut="Ctrl Z"
              disabled={session.past.length === 0}
              onClick={() => store.getState().undo()}
            >
              <Undo2 />
            </ToolButton>
            <ToolButton
              label="Redo edit step"
              shortcut="Ctrl Shift Z"
              disabled={session.future.length === 0}
              onClick={() => store.getState().redo()}
            >
              <RedoDot />
            </ToolButton>
            <button
              type="button"
              onClick={() => store.getState().reset()}
              disabled={!dirty && session.aspect === "free"}
              className="ml-1 h-8 rounded-full px-3 text-[13px] text-foreground/70 outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
            >
              Reset
            </button>
          </div>

          <p
            className="min-w-24 text-center text-[12px] tabular-nums text-muted-foreground"
            aria-label="Output size"
          >
            {output ? `${output.width} × ${output.height} px` : "Crop is too small"}
          </p>
        </div>
      </div>
    </div>
  );
}

/** Darkens everything outside the crop with four rectangles around it. */
function Dim({
  box,
  crop,
}: {
  box: { width: number; height: number };
  crop: { left: number; top: number; width: number; height: number };
}) {
  const shade = "pointer-events-none absolute bg-black/55";
  return (
    <>
      <span className={shade} style={{ left: 0, top: 0, width: box.width, height: crop.top }} />
      <span
        className={shade}
        style={{
          left: 0,
          top: crop.top + crop.height,
          width: box.width,
          height: box.height - crop.top - crop.height,
        }}
      />
      <span
        className={shade}
        style={{ left: 0, top: crop.top, width: crop.left, height: crop.height }}
      />
      <span
        className={shade}
        style={{
          left: crop.left + crop.width,
          top: crop.top,
          width: box.width - crop.left - crop.width,
          height: crop.height,
        }}
      />
    </>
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

export type { EditSession };
