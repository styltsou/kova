import { useId, useLayoutEffect, useRef, useState } from "react";
import { CornerDownLeft, FolderPlus, Loader2, SquarePen, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { initialActionName, invalidActionName } from "@/features/folders/action-name";
import { performFolderAction } from "@/features/folders/actions";
import type { ActionStep } from "@/features/palette/action-step";
import { usePaletteStore } from "@/features/palette/palette-store";
import { describeTrashRequest, trashSelection } from "@/features/trash/actions/trash";
import { errorMessage } from "@/lib/bindings";
import { toastName } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Replaces just the chosen action row, keeping the surrounding palette mounted. */
export function PaletteActionStep({
  step,
  back,
  close,
  compact = false,
}: {
  step: ActionStep;
  back: () => void;
  close: () => void;
  compact?: boolean;
}) {
  const folder = step.kind === "folder" ? step.request : null;
  const naming = folder !== null && folder.kind !== "trash";
  const creating = folder?.kind === "create";
  const [name, setName] = useState(() => (folder ? initialActionName(folder) : ""));
  const [error, setError] = useState<string | null>(null);
  const busy = usePaletteStore((state) => state.busy);
  const pending = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const blocked = busy || (naming && folder !== null && invalidActionName(folder, name));
  const action = naming ? (creating ? "Create folder" : "Rename") : "Move to Trash";
  const title = stepTitle(step);
  const Icon = naming ? (creating ? FolderPlus : SquarePen) : Trash2;

  useLayoutEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    } else cancelRef.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (!busy && error) (inputRef.current ?? cancelRef.current)?.focus();
  }, [busy, error]);

  const submit = async () => {
    if (pending.current || blocked) return;
    pending.current = true;
    usePaletteStore.getState().setBusy(true);
    setError(null);
    try {
      if (step.kind === "folder") await performFolderAction(step.request, name);
      else await trashSelection(step.request);
      usePaletteStore.getState().setBusy(false);
      close();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      pending.current = false;
      usePaletteStore.getState().setBusy(false);
    }
  };

  return (
    <form
      data-palette-action
      role="group"
      aria-label={title}
      className={cn(
        "rounded-lg bg-foreground/[0.08] text-[14px]",
        compact ? "px-2.5 py-1.5" : "px-3 py-2",
      )}
      aria-busy={busy || undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        // Text editing and Tab belong to the row's controls, not cmdk or picker navigation.
        // Keep the palette toggle available when nothing is running.
        const toggle =
          (event.ctrlKey || event.metaKey) && ["k", "p"].includes(event.key.toLowerCase());
        if (!toggle) event.stopPropagation();
        // A held Enter must not select a command and then submit its next step. Composition
        // Enter commits text only; normal text editing and Tab keep their native behaviour.
        if (busy || (event.key === "Enter" && (event.repeat || event.nativeEvent.isComposing))) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className={cn("flex min-h-6 items-center", compact ? "gap-2.5" : "gap-3")}>
        {naming ? (
          <>
            <Icon
              aria-hidden="true"
              className={cn("shrink-0 text-kova-accent", compact ? "size-4" : "size-[18px]")}
            />
            <input
              ref={inputRef}
              aria-label={folder.kind === "renameMedia" ? "Name" : "Folder name"}
              aria-describedby={error ? errorId : undefined}
              aria-invalid={Boolean(error)}
              value={name}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              className="h-6 min-w-0 flex-1 bg-transparent outline-none"
            />
            <div className={cn("inline-flex shrink-0 items-center", compact ? "gap-1.5" : "gap-2")}>
              <Button
                ref={cancelRef}
                type="button"
                size="icon-sm"
                className="size-6 rounded-md border-0 shadow-none dark:shadow-none"
                variant="secondary"
                aria-label="Cancel"
                title="Cancel"
                disabled={busy}
                onClick={back}
              >
                <X aria-hidden="true" />
              </Button>
              <Button
                type="submit"
                size="icon-sm"
                className="size-6 rounded-md border-0 shadow-none dark:shadow-none"
                variant="default"
                aria-label={action}
                title={action}
                disabled={blocked}
              >
                {busy ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <CornerDownLeft aria-hidden="true" className="size-3.5" />
                )}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Trash2
              aria-hidden="true"
              className={cn("shrink-0 text-destructive", compact ? "size-4" : "size-[18px]")}
            />
            <span className="min-w-0 flex-1 truncate text-destructive" title={title}>
              Move to Trash
            </span>
            <div className={cn("inline-flex shrink-0 items-center", compact ? "gap-1.5" : "gap-2")}>
              <Button
                ref={cancelRef}
                type="button"
                size="icon-sm"
                className="size-6 rounded-md border-0 shadow-none dark:shadow-none"
                variant="secondary"
                aria-label="Cancel"
                title="Cancel"
                disabled={busy}
                onClick={back}
              >
                <X aria-hidden="true" />
              </Button>
              <Button
                type="submit"
                size="icon-sm"
                className="size-6 rounded-md border-0 shadow-none dark:shadow-none"
                variant="destructive-primary"
                aria-label="Move to Trash"
                title="Move to Trash"
                disabled={blocked}
              >
                {busy ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <CornerDownLeft aria-hidden="true" className="size-3.5" />
                )}
              </Button>
            </div>
          </>
        )}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="mt-1 text-[13px] break-words text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function stepTitle(step: ActionStep): string {
  if (step.kind === "folder") {
    const request = step.request;
    if (request.kind === "create") return "New folder";
    if (request.kind !== "trash") return `Rename “${request.name}”`;
    return `Move “${toastName(request.name)}” to Trash?`;
  }
  const [folder] = step.request.folders;
  if (folder && step.request.folders.length === 1 && step.request.photos.length === 0) {
    return `Move “${toastName(folder.name)}” to Trash?`;
  }
  return `Move ${describeTrashRequest(step.request)} to Trash?`;
}
