import { TriangleAlert, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useToastStore } from "@/features/trash/toast-store";
import { ERROR_GLASS, FLOATING_GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * Toast motion, after Emil Kowalski's (Sonner): it rises from its own height below its place
 * while fading in, and leaves the way it came, faster. Toasts are an allowed exception to the
 * 300ms rule for UI motion. With reduced motion on, `MotionConfig` keeps only the fade.
 */
const ENTER = { duration: 0.35, ease: EASE_OUT };
const EXIT = { duration: 0.15, ease: EASE_OUT };

/** One transient message at a time, bottom centre, above the viewer. */
export function Toaster() {
  const toast = useToastStore((state) => state.toast);
  const dismiss = useToastStore((state) => state.dismiss);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
      {/* `popLayout`: a toast that replaces another comes in at once, in the same place, while
          the old one leaves. */}
      <AnimatePresence mode="popLayout">
        {toast ? (
          <m.div
            key={toast.id}
            role={toast.kind === "error" ? "alert" : "status"}
            initial={{ opacity: 0, y: "100%" }}
            animate={{ opacity: 1, y: 0, transition: ENTER }}
            exit={{ opacity: 0, y: "100%", transition: EXIT }}
            className={cn(
              toast.kind === "error" ? ERROR_GLASS : FLOATING_GLASS,
              // A pill on one line (20px is half its height); a rounded card if it wraps.
              "pointer-events-auto flex max-w-xl items-center gap-2 rounded-[20px] py-1.5 pr-1.5 pl-4 text-[13px] text-foreground",
            )}
          >
            {toast.kind === "error" ? (
              <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            ) : null}
            <span className="min-w-0 py-0.5">{toast.message}</span>
            {toast.action && toast.actionLabel ? (
              <button
                type="button"
                onClick={() => {
                  toast.action?.();
                  dismiss(toast.id);
                }}
                className="h-7 shrink-0 rounded-full px-3 font-medium text-kova-accent-text outline-none transition-colors hover:bg-foreground/[0.14] focus-visible:ring-2 focus-visible:ring-ring"
              >
                {toast.actionLabel}
              </button>
            ) : null}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismiss(toast.id)}
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                // The same 14% hover tint as the viewer's glass buttons; red on an error toast.
                toast.kind === "error"
                  ? "text-destructive/75 hover:bg-destructive/15 hover:text-destructive"
                  : "text-muted-foreground hover:bg-foreground/[0.14] hover:text-foreground",
              )}
            >
              <X className="size-3.5" />
            </button>
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
