import { SegmentedControl, type SegmentedOption } from "@/components/shared/segmented-control";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { CloudSettings } from "@/features/cloud/CloudSettings";
import { SearchSettings } from "@/features/search/SearchSettings";
import { useUIStore, type SaveShortcut, type ViewerBackdrop } from "@/stores/ui-store";
import type { ThemeMode } from "@/types/gallery";

const THEME_OPTIONS: readonly SegmentedOption<ThemeMode>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const SAVE_OPTIONS: readonly SegmentedOption<SaveShortcut>[] = [
  { value: "ask", label: "Ask" },
  { value: "replace", label: "Replace" },
  { value: "copy", label: "Save as copy" },
];

const BACKDROP_OPTIONS: readonly SegmentedOption<ViewerBackdrop>[] = [
  { value: "plain", label: "Plain" },
  { value: "blur", label: "Blurred photo" },
];

interface SettingRowProps {
  id: string;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function SettingRow({ id, label, checked, onCheckedChange }: SettingRowProps) {
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={id} className="text-xs">
        {label}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

/** App-wide settings. Opened from the main menu or Ctrl+,; Escape closes it. */
export function SettingsDialog() {
  const open = useUIStore((state) => state.settingsOpen);
  const setOpen = useUIStore((state) => state.setSettingsOpen);
  const theme = useUIStore((state) => state.theme);
  const setTheme = useUIStore((state) => state.setTheme);
  const showVideos = useUIStore((state) => state.showVideos);
  const setShowVideos = useUIStore((state) => state.setShowVideos);
  const playVideosOnHover = useUIStore((state) => state.playVideosOnHover);
  const setPlayVideosOnHover = useUIStore((state) => state.setPlayVideosOnHover);

  const viewerBackdrop = useUIStore((state) => state.viewerBackdrop);
  const setViewerBackdrop = useUIStore((state) => state.setViewerBackdrop);

  const saveShortcut = useUIStore((state) => state.saveShortcut);
  const setSaveShortcut = useUIStore((state) => state.setSaveShortcut);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="max-h-[88vh] overflow-y-auto">
        <header className="pt-3 pr-12 pl-4">
          <DialogTitle>Settings</DialogTitle>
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
        <div className="border-t border-border/60 p-4">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">
            Viewer background
          </h3>
          <SegmentedControl
            className="mt-2 w-full"
            ariaLabel="Viewer background"
            value={viewerBackdrop}
            options={BACKDROP_OPTIONS}
            onValueChange={setViewerBackdrop}
            variant="label"
            fill
          />
        </div>
        <div className="border-t border-border/60 p-4">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">Videos</h3>
          <div className="mt-2 flex flex-col gap-3">
            <SettingRow
              id="setting-show-videos"
              label="Show videos"
              checked={showVideos}
              onCheckedChange={setShowVideos}
            />
            <SettingRow
              id="setting-play-on-hover"
              label="Play videos on hover"
              checked={playVideosOnHover}
              onCheckedChange={setPlayVideosOnHover}
            />
          </div>
        </div>
        <div className="border-t border-border/60 p-4">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground">
            When saving edits with Ctrl+S
          </h3>
          <SegmentedControl
            className="mt-2 w-full"
            ariaLabel="When saving edits with Ctrl+S"
            value={saveShortcut}
            options={SAVE_OPTIONS}
            onValueChange={setSaveShortcut}
            variant="label"
            fill
          />
        </div>
        <SearchSettings />
        <CloudSettings />
      </DialogContent>
    </Dialog>
  );
}
