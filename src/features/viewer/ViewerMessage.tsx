import { ArrowLeft, ImageOff } from "lucide-react";
import { ERROR_GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";

export function ViewerMessage({
  title,
  body,
  onClose,
}: {
  title: string;
  body: string;
  onClose: () => void;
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
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{body}</p>
        <button
          type="button"
          onClick={onClose}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md border border-foreground/15 px-2.5 text-xs font-medium outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Back to grid
        </button>
      </div>
    </div>
  );
}
