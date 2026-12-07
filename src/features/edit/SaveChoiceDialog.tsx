import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { SaveMode } from "@/types/gallery";

interface SaveChoiceDialogProps {
  onChoose: (mode: SaveMode, remember: boolean) => void;
  onClose: () => void;
}

/** What Ctrl+S asks until a choice is remembered. Mounted only while open. */
export function SaveChoiceDialog({ onChoose, onClose }: SaveChoiceDialogProps) {
  const [remember, setRemember] = useState(false);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false}>
        <div className="p-4">
          <DialogTitle>Save changes</DialogTitle>
          <DialogDescription>Replace the original, or keep it and save a copy?</DialogDescription>
          <label className="mt-4 flex w-fit items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              className="size-3.5 accent-primary"
            />
            Remember my choice
          </label>
        </div>
        <div className="flex justify-end gap-2 border-t border-border/60 p-3">
          <Button variant="ghost" size="sm" className="mr-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="outline" size="sm" onClick={() => onChoose("copy", remember)}>
            Save as copy
          </Button>
          <Button size="sm" autoFocus onClick={() => onChoose("replace", remember)}>
            Replace
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
