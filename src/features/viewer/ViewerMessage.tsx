import { ArrowLeft, ImageOff } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ERROR_GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";

const BUTTON =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-foreground/15 px-2.5 text-xs font-medium outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The viewer's red-tinted glass card for a photo or video it cannot show. `action` adds a second
 * way out beside Back to grid (opening the file in another app, for example).
 */
export function ViewerMessage({
  title,
  body,
  onClose,
  action,
}: {
  title: string;
  body: string;
  onClose: () => void;
  action?: { label: string; icon: LucideIcon; onClick: () => void };
}) {
  return (
    <div role="alert" className="absolute inset-0 flex items-center justify-center px-6">
      <div
        className={cn(
          ERROR_GLASS,
          "flex max-w-sm flex-col items-center rounded-2xl px-8 py-7 text-center",
        )}
      >
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-destructive/15 text-destructive">
          <ImageOff className="size-5" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="mt-1 text-xs leading-5 break-words text-muted-foreground">{body}</p>
        <div className="mt-4 flex items-center gap-2">
          {action ? (
            <button
              type="button"
              onClick={action.onClick}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              className={BUTTON}
            >
              <action.icon className="size-3.5" aria-hidden="true" />
              {action.label}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={BUTTON}
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to grid
          </button>
        </div>
      </div>
    </div>
  );
}
