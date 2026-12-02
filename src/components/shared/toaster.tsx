import { TriangleAlert, X } from "lucide-react";
import { useToastStore } from "@/features/trash/toast-store";
import { GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";

/** One transient message at a time, bottom centre, above the viewer. */
export function Toaster() {
  const toast = useToastStore((state) => state.toast);
  const dismiss = useToastStore((state) => state.dismiss);

  if (!toast) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
      <div
        key={toast.id}
        role={toast.kind === "error" ? "alert" : "status"}
        className={cn(
          GLASS,
          "pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg py-2 pr-2 pl-3.5 text-[13px] animate-in fade-in-0 slide-in-from-bottom-2 duration-200 ease-out motion-reduce:animate-none",
        )}
      >
        {toast.kind === "error" ? (
          <TriangleAlert
            className="size-4 shrink-0 text-amber-600 dark:text-amber-500"
            aria-hidden="true"
          />
        ) : null}
        <span className="min-w-0">{toast.message}</span>
        {toast.action && toast.actionLabel ? (
          <button
            type="button"
            onClick={() => {
              toast.action?.();
              dismiss(toast.id);
            }}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-folio-accent outline-none hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {toast.actionLabel}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => dismiss(toast.id)}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
