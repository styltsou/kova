import { SegmentedControl, type SegmentedOption } from "@/components/shared/segmented-control";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUIStore } from "@/stores/ui-store";
import type { ThemeMode } from "@/types/gallery";

const THEME_OPTIONS: readonly SegmentedOption<ThemeMode>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** App-wide settings. Opened from the main menu or Ctrl+,; Escape closes it. */
export function SettingsDialog() {
  const open = useUIStore((state) => state.settingsOpen);
  const setOpen = useUIStore((state) => state.setSettingsOpen);
  const theme = useUIStore((state) => state.theme);
  const setTheme = useUIStore((state) => state.setTheme);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <header className="border-b border-border/60 py-3 pr-12 pl-4">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Changes apply immediately.</DialogDescription>
        </header>
        <div className="p-4">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">
            Appearance
          </h3>
          <SegmentedControl
            className="mt-2 w-full"
            ariaLabel="Appearance"
            value={theme}
            options={THEME_OPTIONS}
            onValueChange={setTheme}
            variant="label"
            fill
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
