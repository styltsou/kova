import { FULL, presetRatio, type Handle } from "@/features/edit/crop";
import { useEditStore, type EditSession } from "@/features/edit/edit-store";
import { useCropDrag } from "@/features/edit/interaction/use-crop-drag";
import { Dim, Thirds } from "@/features/edit/preview/CropGuides";
import type { CropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { cn } from "@/lib/utils";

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

/** Inside the same moving layer as the image, so its edges track the photo throughout the fit. */
export function CropStage({ geometry }: { geometry: CropGeometry }) {
  const session = useEditStore((state) => state.session);
  return session ? <CropFrame session={session} geometry={geometry} /> : null;
}

function CropFrame({ session, geometry }: { session: EditSession; geometry: CropGeometry }) {
  const crop = session.crop ?? FULL;
  const { box, visual } = geometry;
  const ratio = presetRatio(session.aspect, visual.width, visual.height);
  const { dragging, beginDrag, moveDrag, endDrag } = useCropDrag(session, crop, box, visual, ratio);
  const cropBox = {
    left: crop.x * box.width,
    top: crop.y * box.height,
    width: crop.w * box.width,
    height: crop.h * box.height,
  };

  return (
    <div className="absolute inset-0 select-none animate-in fade-in duration-[160ms] ease-out motion-reduce:animate-none">
      <div
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        style={{ width: box.width, height: box.height }}
      >
        <Dim box={box} crop={cropBox} />

        <div
          data-testid="crop-frame"
          onPointerDown={(event) => beginDrag(event, "move")}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className="absolute cursor-move touch-none outline outline-1 -outline-offset-1 outline-white/90"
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
  );
}
