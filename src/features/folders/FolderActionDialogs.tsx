import { useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/shared/text-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorMessage } from "@/lib/bindings";
import { performFolderAction } from "@/features/folders/actions";
import {
  useFolderActionStore,
  type FolderActionRequest,
} from "@/features/folders/folder-action-store";

/** Global so refreshing or virtualizing a folder tile cannot unmount its pending dialog. */
export function FolderActionDialogs() {
  const request = useFolderActionStore((state) => state.request);
  return request ? <FolderActionDialog key={request.id} request={request} /> : null;
}

function FolderActionDialog({ request }: { request: FolderActionRequest }) {
  const close = useFolderActionStore((state) => state.close);
  const media = request.kind === "renameMedia";
  const stem = media ? request.name.slice(0, request.name.lastIndexOf(".")) : request.name;
  const [name, setName] = useState(request.kind === "create" ? "New folder" : stem);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const naming = request.kind === "create" || request.kind === "rename" || media;
  const renaming = request.kind === "rename" || media;
  const invalidName =
    name.trim().length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    name === "." ||
    name === ".." ||
    (renaming && name === stem);
  const blocked = busy || (naming && invalidName);

  const submit = async () => {
    if (pending.current || blocked) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await performFolderAction(request, name);
      close();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const onOpenChange = (open: boolean) => {
    if (!open && !pending.current) close();
  };
  const spinner = busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null;
  const closeButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="absolute top-4 right-4 text-muted-foreground hover:text-foreground"
      aria-label="Close rename dialog"
      disabled={busy}
      onClick={() => {
        if (!pending.current) close();
      }}
    >
      <X aria-hidden="true" />
    </Button>
  );

  if (naming) {
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          {...(renaming ? { "aria-describedby": undefined } : {})}
          onEscapeKeyDown={(event) => {
            if (pending.current) event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
            inputRef.current?.select();
          }}
        >
          {renaming ? closeButton : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className={`space-y-4 px-4 pt-4 pb-3 ${renaming ? "text-left" : "text-center"}`}>
              <div>
                <DialogTitle
                  className={`text-base leading-6 break-words ${renaming ? "pr-8" : ""}`}
                >
                  {request.kind === "create" ? "New folder" : `Rename “${request.name}”`}
                </DialogTitle>
                {request.kind === "create" ? (
                  <DialogDescription className="mt-1 text-sm leading-5">
                    {`Create in “${request.name}”.`}
                  </DialogDescription>
                ) : null}
              </div>
              <label className="flex flex-col gap-1.5 text-sm">
                <span>{media ? "Name" : "Folder name"}</span>
                <TextInput
                  ref={inputRef}
                  className={`h-9 text-sm ${renaming ? "text-left" : "text-center"}`}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError(null);
                  }}
                  disabled={busy}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? "folder-action-error" : undefined}
                />
              </label>
              {error ? (
                <p
                  id="folder-action-error"
                  role="alert"
                  className="break-words text-sm text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-3 px-4 pb-4">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                disabled={busy}
                onClick={close}
              >
                Cancel
              </Button>
              <Button type="submit" size="lg" className="w-full" disabled={blocked}>
                {spinner}
                {request.kind === "create" ? "Create folder" : "Rename"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent
        size="content"
        aria-describedby={undefined}
        className="gap-3 bg-background p-4 text-center text-foreground"
        onEscapeKeyDown={(event) => {
          if (pending.current) event.preventDefault();
        }}
      >
        <div className="min-w-0">
          <AlertDialogTitle className="break-words text-base leading-6 font-semibold">
            {`Move “${request.name}” to Trash?`}
          </AlertDialogTitle>
        </div>
        {error ? (
          <p role="alert" className="w-0 min-w-full break-words text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <AlertDialogCancel size="lg" variant="secondary" className="w-full" disabled={busy}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            size="lg"
            variant="destructive-primary"
            className="relative w-full"
            aria-busy={busy || undefined}
            disabled={blocked}
            onClick={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <span className={busy ? "opacity-0" : undefined}>Move to Trash</span>
            {busy ? (
              <Loader2 className="absolute inset-0 m-auto size-4 animate-spin" aria-hidden="true" />
            ) : null}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
