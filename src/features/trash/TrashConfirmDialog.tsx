import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toastName } from "@/lib/format";
import {
  describeTrashRequest,
  trashSelection,
  type TrashRequest,
} from "@/features/trash/actions/trash";
import { useTrashConfirmStore } from "@/features/trash/trash-confirm-store";

/** Asks before a selection with folders, or a large one, goes to the Trash. Mounted once, in the app shell. */
export function TrashConfirmDialog() {
  const request = useTrashConfirmStore((state) => state.request);
  return request ? <TrashConfirm request={request} /> : null;
}

/** One folder alone reads like the folder menu's own confirmation. */
function confirmTitle(request: TrashRequest): string {
  const [folder] = request.folders;
  if (folder && request.folders.length === 1 && request.photos.length === 0) {
    return `Move “${toastName(folder.name)}” to Trash?`;
  }
  return `Move ${describeTrashRequest(request)} to Trash?`;
}

function TrashConfirm({ request }: { request: TrashRequest }) {
  const close = useTrashConfirmStore((state) => state.close);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    // trashSelection reports its own result and failures in the toast.
    await trashSelection(request);
    pending.current = false;
    close();
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) close();
      }}
    >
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
            {confirmTitle(request)}
          </AlertDialogTitle>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <AlertDialogCancel size="lg" variant="secondary" className="w-full" disabled={busy}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            size="lg"
            variant="destructive-primary"
            className="relative w-full"
            aria-busy={busy || undefined}
            disabled={busy}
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
