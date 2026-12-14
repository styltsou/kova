import { FolderOpen, Images } from "lucide-react";

/** The first screen, before any folder is open. */
export function Welcome({ onOpenFolder }: { onOpenFolder: () => void }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Images className="size-6" aria-hidden="true" />
      </span>
      <h1 className="text-sm font-medium">Open a folder to start browsing</h1>
      <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
        Kova reads images straight from disk. Nothing is imported or uploaded.
      </p>
      <button
        type="button"
        onClick={onOpenFolder}
        className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/85"
      >
        <FolderOpen className="size-3.5" aria-hidden="true" />
        Open folder
      </button>
    </section>
  );
}
