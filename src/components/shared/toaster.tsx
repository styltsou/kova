import { useState, type ReactNode } from "react";
import { Loader2, TriangleAlert, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useToastStore } from "@/features/trash/toast-store";
import { useElementSize } from "@/hooks/use-element-size";
import { FLOATING_GLASS_HOVER, GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";

/**
 * The selection pill's timing: it rises half its height while fading in, and leaves the way it
 * came, faster. With reduced motion on, `MotionConfig` keeps only the fade.
 */
const ENTER = { duration: 0.16, ease: EASE_OUT };
const EXIT = { duration: 0.12, ease: EASE_OUT };

/** One transient message at a time, bottom centre, above the viewer. */
export function Toaster() {
  const toast = useToastStore((state) => state.toast);
  const dismiss = useToastStore((state) => state.dismiss);
  const [usedId, setUsedId] = useState<number | null>(null);
  // Sit above the selection pill while it is showing.
  const raised = useUIStore((state) => state.selectedPaths.length > 0 && !state.viewerPath);
  const separateDismiss = Boolean(toast?.action && toast.actionLabel);
  const dismissButton = toast ? (
    <button
      type="button"
      aria-label="Dismiss"
      onClick={() => dismiss(toast.id)}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        separateDismiss ? [GLASS, "size-10"] : "size-7",
        toast.kind === "error"
          ? [
              "text-destructive/75 hover:text-destructive",
              separateDismiss
                ? "hover:bg-[linear-gradient(color-mix(in_oklab,var(--destructive)_15%,transparent),color-mix(in_oklab,var(--destructive)_15%,transparent))]"
                : "hover:bg-destructive/15",
            ]
          : [
              "text-muted-foreground hover:text-foreground",
              separateDismiss ? FLOATING_GLASS_HOVER : "hover:bg-foreground/[0.14]",
            ],
      )}
    >
      <X className="size-3.5" />
    </button>
  ) : null;

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4",
        raised ? "bottom-18" : "bottom-5",
      )}
    >
      {/* Message and dismiss island move together. The main pill still morphs between messages. */}
      <AnimatePresence>
        {toast ? (
          <m.div
            key="toast"
            initial={{ opacity: 0, y: "50%" }}
            animate={{ opacity: 1, y: 0, transition: ENTER }}
            exit={{ opacity: 0, y: "50%", transition: EXIT }}
            className="pointer-events-auto flex max-w-full items-center gap-2 text-[13px] text-foreground"
          >
            <div className={cn(GLASS, "min-w-0 overflow-hidden rounded-[20px]")}>
              <Morph key="morph" reserveDismiss={separateDismiss}>
                <div
                  key={toast.id}
                  role={toast.kind === "error" ? "alert" : "status"}
                  className="flex items-center gap-2 py-1.5 pr-1.5 pl-4 animate-in fade-in duration-150 ease-out"
                >
                  {toast.kind === "error" ? (
                    <TriangleAlert
                      className="size-4 shrink-0 text-destructive"
                      aria-hidden="true"
                    />
                  ) : toast.kind === "loading" ? (
                    <Loader2
                      className="size-4 shrink-0 animate-spin text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span className="min-w-0 break-words py-0.5">{toast.message}</span>
                  {toast.action && toast.actionLabel ? (
                    <button
                      type="button"
                      // The toast stays: what the action reports takes its place. Once only.
                      disabled={usedId === toast.id}
                      onClick={() => {
                        setUsedId(toast.id);
                        toast.action?.();
                      }}
                      className="h-7 shrink-0 rounded-full px-3 font-medium bg-kova-accent/12 text-kova-accent-text outline-none transition-colors hover:bg-kova-accent/22 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    >
                      {toast.actionLabel}
                    </button>
                  ) : null}
                  {separateDismiss ? null : dismissButton}
                </div>
              </Morph>
            </div>
            {separateDismiss ? dismissButton : null}
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Eases its own size to its content's, so a change of message reshapes the toast. */
function Morph({ children, reserveDismiss }: { children: ReactNode; reserveDismiss: boolean }) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  return (
    <div
      className="overflow-hidden transition-[width,height] duration-150 ease-in-out motion-reduce:transition-none"
      style={size.width ? size : undefined}
    >
      <div
        ref={ref}
        className={cn(
          "w-max",
          reserveDismiss
            ? "max-w-[min(36rem,calc(100vw-5rem))]"
            : "max-w-[min(36rem,calc(100vw-2rem))]",
        )}
      >
        {children}
      </div>
    </div>
  );
}
