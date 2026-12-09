import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Shortcut } from "@/components/ui/kbd";
import { useUIStore } from "@/stores/ui-store";

interface ShortcutRow {
  label: string;
  /** Space-separated keys, as `Shortcut` draws them. */
  keys: string;
}

interface ShortcutGroup {
  heading: string;
  rows: ShortcutRow[];
}

/** Every global shortcut, grouped the way it is used. Keep in step with `docs/interaction.md`. */
const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    heading: "General",
    rows: [
      { label: "Open folder", keys: "Ctrl O" },
      { label: "Find photos", keys: "Ctrl F" },
      { label: "Command palette", keys: "Ctrl K or Ctrl P" },
      { label: "Settings", keys: "Ctrl ," },
      { label: "Keyboard shortcuts", keys: "Ctrl /" },
      { label: "Toggle sidebar", keys: "Ctrl B" },
      { label: "Back", keys: "Alt ←" },
      { label: "Forward", keys: "Alt →" },
      { label: "Refresh", keys: "F5" },
    ],
  },
  {
    heading: "View",
    rows: [
      { label: "Flat view", keys: "Ctrl 1" },
      { label: "Masonry layout", keys: "Ctrl 2" },
      { label: "Zoom in", keys: "Ctrl +" },
      { label: "Zoom out", keys: "Ctrl −" },
      { label: "Reset zoom", keys: "Ctrl 0" },
    ],
  },
  {
    heading: "Photos",
    rows: [
      { label: "Open", keys: "Enter" },
      { label: "Toggle selection", keys: "Space" },
      { label: "Select all", keys: "Ctrl A" },
      { label: "Clear selection", keys: "Esc" },
      { label: "Edit", keys: "E" },
      { label: "Rotate right", keys: "R" },
      { label: "Rotate left", keys: "Shift R" },
      { label: "Rename", keys: "F2" },
      { label: "Copy", keys: "Ctrl C" },
      { label: "Duplicate", keys: "Ctrl D" },
      { label: "Paste", keys: "Ctrl V" },
      { label: "Move to Trash", keys: "Delete" },
      { label: "Undo", keys: "Ctrl Z" },
    ],
  },
  {
    heading: "Viewer",
    rows: [
      { label: "Previous / next photo", keys: "← or →" },
      { label: "Info panel", keys: "I" },
      { label: "Zoom in", keys: "+" },
      { label: "Zoom out", keys: "−" },
      { label: "Fit", keys: "0" },
      { label: "Close viewer", keys: "Esc or Backspace" },
    ],
  },
  {
    heading: "Videos",
    rows: [
      { label: "Play / pause", keys: "Space or K" },
      { label: "Back 10 seconds", keys: "J" },
      { label: "Forward 10 seconds", keys: "L" },
      { label: "Back 5 seconds", keys: "Shift ←" },
      { label: "Forward 5 seconds", keys: "Shift →" },
      { label: "Volume", keys: "↑ or ↓" },
      { label: "Mute", keys: "M" },
      { label: "Full screen", keys: "F" },
      { label: "Go to start", keys: "Home" },
    ],
  },
];

/**
 * The keyboard map in one place. Opened from the main menu, the palette, or Ctrl+/; it layers
 * above the grid, the viewer and edit mode, and owns the keyboard while it is open.
 */
export function ShortcutsDialog() {
  const open = useUIStore((state) => state.shortcutsOpen);
  const setOpen = useUIStore((state) => state.setShortcutsOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[85vh] w-[min(94vw,44rem)] flex-col overflow-hidden"
        closeLabel="Close keyboard shortcuts"
        instant
      >
        <header className="shrink-0 pt-4 pr-12 pb-3 pl-4">
          <DialogTitle className="text-[15px]">Keyboard shortcuts</DialogTitle>
        </header>
        <div className="grid min-h-0 items-start gap-x-8 gap-y-5 overflow-y-auto px-4 pb-4 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.heading}>
              <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">
                {group.heading}
              </h3>
              <dl className="mt-2 space-y-2">
                {group.rows.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-4">
                    <dt className="text-xs">{row.label}</dt>
                    <dd className="shrink-0">
                      <Shortcut keys={row.keys} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
