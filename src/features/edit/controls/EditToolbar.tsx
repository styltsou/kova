import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from "lucide-react";
import { SegmentedControl } from "@/components/shared/segmented-control";
import { Divider, ToolButton } from "@/features/edit/controls/buttons";
import { ASPECT_PRESETS } from "@/features/edit/crop";
import { useEditStore, type EditSession } from "@/features/edit/edit-store";
import { FLOATING_GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";

export function EditToolbar({ session }: { session: EditSession }) {
  const store = useEditStore;
  return (
    // Bottom: the crop's aspect presets and the transforms, each on its own surface. Side by
    // side on a wide window, stacked on a narrow one.
    <div className="flex flex-wrap items-center justify-center gap-2">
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
          shortcut="M"
          onClick={() => store.getState().apply("flipH")}
        >
          <FlipHorizontal2 />
        </ToolButton>
        <ToolButton
          label="Flip vertical"
          shortcut="Shift M"
          onClick={() => store.getState().apply("flipV")}
        >
          <FlipVertical2 />
        </ToolButton>
      </div>
    </div>
  );
}
