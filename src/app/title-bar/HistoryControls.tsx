import { ArrowLeft, ArrowRight } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { iconButton } from "@/components/shared/title-bar-button";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";

/** Back and forward through the folder history. */
export function HistoryControls() {
  const canGoBack = useUIStore((state) => state.historyIndex > 0);
  const canGoForward = useUIStore(
    (state) => state.historyIndex >= 0 && state.historyIndex < state.history.length - 1,
  );
  const goBack = useUIStore((state) => state.goBack);
  const goForward = useUIStore((state) => state.goForward);

  return (
    <div className="app-titlebar-history flex shrink-0 items-center gap-0.5">
      <Tip label="Back" shortcut="Alt ←">
        <button
          type="button"
          aria-label="Back"
          disabled={!canGoBack}
          onClick={goBack}
          className={cn(iconButton, "ml-1")}
        >
          <ArrowLeft />
        </button>
      </Tip>
      <Tip label="Forward" shortcut="Alt →">
        <button
          type="button"
          aria-label="Forward"
          disabled={!canGoForward}
          onClick={goForward}
          className={iconButton}
        >
          <ArrowRight />
        </button>
      </Tip>
    </div>
  );
}
