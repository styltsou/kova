import { Loader2, Redo2, Undo2 } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { Divider, ToolButton } from "@/features/edit/controls/buttons";
import { isDirty, outputPixels, useEditStore, type EditSession } from "@/features/edit/edit-store";
import { FLOATING_GLASS, FLOATING_GLASS_HOVER } from "@/lib/glass";
import { cn } from "@/lib/utils";
import type { SaveMode } from "@/types/gallery";

export function EditHeader({
  session,
  save,
  cancel,
}: {
  session: EditSession;
  save: (mode: SaveMode) => Promise<void>;
  cancel: () => void;
}) {
  const store = useEditStore;
  const output = outputPixels(session);
  const dirty = isDirty(session);
  const canSave = dirty && output !== null && !session.saving;

  return (
    // Optical centring (measured in the native window, 2026-12-07): the word buttons (Reset,
    // Cancel, Save) and the undo/redo arrows sat 1-2px low, since lowercase letters and these
    // arrows carry their weight below the line's centre. `pb-0.5` and `-translate-y-px`
    // lift them 1px; digits and the chevron were already centred and are left alone.
    // Top: history on the left, the size the crop produces in the middle, the decision on the
    // right. Three columns, so the size stays centred and never runs into either side. The
    // file's name is already the last segment of the title bar's breadcrumb.
    <div className="grid h-10 grid-cols-[1fr_auto_1fr] items-center gap-2">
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
          "inline-flex h-10 items-center rounded-full px-3.5 text-xs leading-4 font-medium whitespace-nowrap tabular-nums",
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
            "inline-flex h-10 items-center rounded-full px-4 pb-0.5 text-[13px] font-medium text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
          )}
        >
          Cancel
        </button>

        <Tip label="Save as copy" shortcut="Ctrl Shift S">
          <button
            type="button"
            onClick={() => void save("copy")}
            disabled={!canSave}
            className={cn(
              FLOATING_GLASS,
              FLOATING_GLASS_HOVER,
              "inline-flex h-10 items-center rounded-full px-4 pb-0.5 text-[13px] font-medium whitespace-nowrap text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
            )}
          >
            Save as copy
          </button>
        </Tip>

        <Tip label={dirty ? "Save" : "No changes to save"} shortcut="Ctrl S or Enter">
          <button
            type="button"
            onClick={() => void save("replace")}
            disabled={!canSave}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-4 pb-0.5 text-[13px] font-medium text-primary-foreground shadow-[0_1px_3px_rgb(0_0_0/0.2)] outline-none transition-colors hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
          >
            {session.saving ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            Save
          </button>
        </Tip>
      </div>
    </div>
  );
}
