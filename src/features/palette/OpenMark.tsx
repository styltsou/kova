import { ChevronRight } from "lucide-react";

/** Shown on the highlighted row only. The row is what's clicked; this marks that more follows. */
export function OpenMark() {
  return (
    <span
      aria-hidden="true"
      className="ml-auto hidden size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground group-data-[selected=true]/item:flex"
    >
      <ChevronRight className="size-4" />
    </span>
  );
}
