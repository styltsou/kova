import { useState, type ComponentType, type ReactNode } from "react";
import { Cloud, Film, Image, SlidersHorizontal, Sparkles } from "lucide-react";
import { Tabs } from "radix-ui";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SettingsGroup, SettingsRow } from "@/components/shared/settings/settings-ui";
import { AppIconSettings } from "@/features/app-icon/AppIconSettings";
import { CloudSettings } from "@/features/cloud/CloudSettings";
import { SearchSettings } from "@/features/search/settings/SearchSettings";
import { useUIStore, type ViewerBackdrop } from "@/stores/ui-store";
import type { ThemeMode } from "@/types/gallery";

interface Option<T extends string> {
  value: T;
  label: string;
}

const THEME_OPTIONS: readonly Option<ThemeMode>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const BACKDROP_OPTIONS: readonly Option<ViewerBackdrop>[] = [
  { value: "plain", label: "Plain" },
  { value: "blur", label: "Blurred photo" },
];

export type SettingsSection = "general" | "viewer" | "videos" | "search" | "cloud";

const SECTIONS: readonly {
  value: SettingsSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { value: "general", label: "General", icon: SlidersHorizontal },
  { value: "viewer", label: "Viewer", icon: Image },
  { value: "videos", label: "Videos", icon: Film },
  { value: "search", label: "AI Search", icon: Sparkles },
  { value: "cloud", label: "Cloud accounts", icon: Cloud },
];

interface OptionSelectProps<T extends string> {
  id: string;
  value: T;
  options: readonly Option<T>[];
  onValueChange: (value: T) => void;
}

function OptionSelect<T extends string>({
  id,
  value,
  options,
  onValueChange,
}: OptionSelectProps<T>) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const option = options.find((entry) => entry.value === next);
        if (option) onValueChange(option.value);
      }}
    >
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function GeneralSettings() {
  const theme = useUIStore((state) => state.theme);
  const setTheme = useUIStore((state) => state.setTheme);
  return (
    <SettingsGroup>
      <SettingsRow
        label="Appearance"
        htmlFor="setting-theme"
        description="System follows your desktop's light or dark style."
      >
        <OptionSelect
          id="setting-theme"
          value={theme}
          options={THEME_OPTIONS}
          onValueChange={setTheme}
        />
      </SettingsRow>
      <AppIconSettings />
    </SettingsGroup>
  );
}

function ViewerSettings() {
  const viewerBackdrop = useUIStore((state) => state.viewerBackdrop);
  const setViewerBackdrop = useUIStore((state) => state.setViewerBackdrop);
  const showThumbnailRail = useUIStore((state) => state.showThumbnailRail);
  const setShowThumbnailRail = useUIStore((state) => state.setShowThumbnailRail);
  return (
    <SettingsGroup>
      <SettingsRow
        label="Viewer background"
        htmlFor="setting-backdrop"
        description="Blurred photo fills the space around a photo with a blurred copy of it."
      >
        <OptionSelect
          id="setting-backdrop"
          value={viewerBackdrop}
          options={BACKDROP_OPTIONS}
          onValueChange={setViewerBackdrop}
        />
      </SettingsRow>
      <SettingsRow
        label="Show thumbnail rail"
        htmlFor="setting-thumbnail-rail"
        description="Show thumbnails when the viewer has at least three photos or videos."
      >
        <Switch
          id="setting-thumbnail-rail"
          checked={showThumbnailRail}
          onCheckedChange={setShowThumbnailRail}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

function VideoSettings() {
  const showVideos = useUIStore((state) => state.showVideos);
  const setShowVideos = useUIStore((state) => state.setShowVideos);
  const playVideosOnHover = useUIStore((state) => state.playVideosOnHover);
  const setPlayVideosOnHover = useUIStore((state) => state.setPlayVideosOnHover);
  return (
    <SettingsGroup>
      <SettingsRow
        label="Show videos"
        htmlFor="setting-show-videos"
        description="Off leaves videos out of the grid in every view."
      >
        <Switch id="setting-show-videos" checked={showVideos} onCheckedChange={setShowVideos} />
      </SettingsRow>
      <SettingsRow
        label="Play videos on hover"
        htmlFor="setting-play-on-hover"
        description="A video tile plays without sound while the pointer stays on it."
      >
        <Switch
          id="setting-play-on-hover"
          checked={playVideosOnHover}
          onCheckedChange={setPlayVideosOnHover}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

const PANES: Record<SettingsSection, () => ReactNode> = {
  general: () => <GeneralSettings />,
  viewer: () => <ViewerSettings />,
  videos: () => <VideoSettings />,
  search: () => <SearchSettings />,
  cloud: () => <CloudSettings />,
};

/** App-wide settings. Opened from the main menu or Ctrl+,; Escape closes it. */
export function SettingsDialog() {
  const open = useUIStore((state) => state.settingsOpen);
  const setOpen = useUIStore((state) => state.setSettingsOpen);
  const [section, setSection] = useState<SettingsSection>("general");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        overlay="clear"
        // The title bar stays usable: dragging it or its window controls keeps Settings open.
        onPointerDownOutside={(event) => {
          const target = event.target;
          if (target instanceof Element && target.closest(".app-titlebar")) event.preventDefault();
        }}
        // Centred in the window below the title bar, which the overlay leaves uncovered.
        className="top-[calc(50%+var(--titlebar-height)/2)] flex h-[min(calc(100vh-var(--titlebar-height)-3rem),40rem)] w-[min(94vw,54rem)] overflow-hidden [&>button]:top-4 [&>button]:right-4"
      >
        <Tabs.Root
          orientation="vertical"
          value={section}
          onValueChange={(next) => {
            const found = SECTIONS.find((entry) => entry.value === next);
            if (found) setSection(found.value);
          }}
          className="flex min-h-0 w-full"
        >
          {/* Match New folder's 16px outer padding. Titles and the close button share
              a centre 30px from the top; the sidebar list starts 8px below its title. */}
          <div className="flex w-56 shrink-0 flex-col border-r border-sidebar-border/80 bg-sidebar text-sidebar-foreground px-2 pb-2">
            <div className="flex shrink-0 items-center px-2 pt-4 pb-2">
              <DialogTitle className="text-[15px] leading-7">Settings</DialogTitle>
            </div>
            <Tabs.List aria-label="Settings sections" className="flex flex-col gap-0.5">
              {SECTIONS.map(({ value, label, icon: Icon }) => (
                <Tabs.Trigger
                  key={value}
                  value={value}
                  className="flex h-9 items-center gap-3 rounded-md px-2 text-left text-sm text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=active]:bg-foreground/[0.08] data-[state=active]:font-medium data-[state=active]:text-foreground"
                >
                  <Icon className="size-[18px] shrink-0" />
                  {label}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </div>
          {SECTIONS.map(({ value, label }) => (
            <Tabs.Content
              key={value}
              value={value}
              className="flex min-w-0 flex-1 flex-col outline-none"
            >
              <div className="flex shrink-0 items-center py-4 pr-14 pl-4">
                <h2 className="text-xl leading-7 font-semibold tracking-tight">{label}</h2>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{PANES[value]()}</div>
            </Tabs.Content>
          ))}
        </Tabs.Root>
      </DialogContent>
    </Dialog>
  );
}
