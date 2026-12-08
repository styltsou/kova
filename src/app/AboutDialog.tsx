import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { appVersion } from "@/lib/app-info";
import { useUIStore } from "@/stores/ui-store";

/** Who Kova is: logo, version and one line of what it does. Opened from the main menu. */
export function AboutDialog() {
  const open = useUIStore((state) => state.aboutOpen);
  const setOpen = useUIStore((state) => state.setAboutOpen);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    void appVersion().then((value) => {
      if (current) setVersion(value);
    });
    return () => {
      current = false;
    };
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[min(90vw,20rem)]"
        closeLabel="Close About Kova"
      >
        <header className="pt-3 pr-12 pl-4">
          <DialogTitle>About Kova</DialogTitle>
        </header>
        <div className="flex flex-col items-center gap-3 px-6 pt-4 pb-7 text-center">
          <img src="/kova.svg" alt="" className="size-16" draggable={false} />
          <p className="text-xs tabular-nums text-muted-foreground">Version {version ?? "…"}</p>
          <p className="max-w-56 text-xs leading-5 text-muted-foreground">
            A fast, folder-first image gallery. Your photos stay in their folders, on this computer.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
