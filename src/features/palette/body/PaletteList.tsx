import { Command as Cmdk } from "cmdk";
import { Play, Search } from "lucide-react";
import { Shortcut } from "@/components/ui/kbd";
import { OpenMark } from "@/features/palette/OpenMark";
import { PaletteActionStep } from "@/features/palette/ActionStep";
import type { CommandGroup } from "@/features/palette/commands/types";
import {
  SKELETON_PHOTOS,
  gridClass,
  groupClass,
  iconClass,
  itemClass,
  leadsOn,
} from "@/features/palette/constants";
import { FolderCell } from "@/features/palette/results/FolderCell";
import { folderName } from "@/features/palette/results/folder-results";
import type { PhotoSection } from "@/features/palette/results/photo-sections";
import { Thumbnail } from "@/features/palette/results/Thumbnail";
import type { ActiveStep, Mode } from "@/features/palette/types";
import { noColorsNote, type FieldAnswer } from "@/features/search/field-search";
import { SearchEmptyState } from "@/features/search/SearchEmptyState";
import { cn } from "@/lib/utils";
import { isVideoKind, type SpecialDirs } from "@/types/gallery";
import type { RefObject } from "react";

interface PaletteListProps {
  listRef: RefObject<HTMLDivElement | null>;
  mode: Mode;
  dirs: SpecialDirs | undefined;
  folders: string[];
  sections: PhotoSection[];
  loading: boolean;
  needsSetup: boolean;
  answer: FieldAnswer | null;
  typed: boolean;
  groups: CommandGroup[];
  colored: boolean;
  step: ActiveStep | null;
  nothing: boolean;
  onSelect: (value: string) => () => void;
  onMenu: (value: string) => void;
  onMissing: (path: string) => void;
  onBack: () => void;
  close: () => void;
}

/** The scrollable results: folders, photos, setup, error, actions, and the empty states. */
export function PaletteList({
  listRef,
  mode,
  dirs,
  folders,
  sections,
  loading,
  needsSetup,
  answer,
  typed,
  groups,
  colored,
  step,
  nothing,
  onSelect,
  onMenu,
  onMissing,
  onBack,
  close,
}: PaletteListProps) {
  return (
    <Cmdk.List
      ref={listRef}
      className={cn(
        "scroll-py-12 overflow-y-auto overscroll-contain p-2 [&::-webkit-scrollbar]:hidden",
        mode === "search" ? "max-h-[min(37rem,calc(92vh-13rem))]" : "max-h-[min(30rem,58vh)]",
      )}
    >
      {folders.length > 0 ? (
        <Cmdk.Group heading="Folders" className={cn(groupClass, gridClass, "mb-3 last:mb-0")}>
          {folders.map((path) => (
            <FolderCell
              key={path}
              path={path}
              name={folderName(path, dirs)}
              onSelect={onSelect(`folder:${path}`)}
              onMenu={() => onMenu(`folder:${path}`)}
            />
          ))}
        </Cmdk.Group>
      ) : null}

      {sections.map((section) => (
        <Cmdk.Group
          key={section.id}
          heading={section.heading || undefined}
          className={cn(groupClass, gridClass, "mb-3 last:mb-0")}
        >
          {section.photos.map((photo) => (
            <Cmdk.Item
              key={photo.path}
              value={`photo:${photo.path}`}
              onSelect={onSelect(`photo:${photo.path}`)}
              aria-label={photo.name}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu(`photo:${photo.path}`);
              }}
              className="relative aspect-square cursor-pointer overflow-hidden rounded-lg bg-muted/60 outline-hidden data-[selected=true]:ring-2 data-[selected=true]:ring-kova-accent data-[selected=true]:ring-offset-2 data-[selected=true]:ring-offset-background"
            >
              <Thumbnail photo={photo} onMissing={() => onMissing(photo.path)} />
              {isVideoKind(photo.kind) ? (
                <Play
                  aria-hidden="true"
                  className="absolute right-1.5 bottom-1.5 size-4 fill-white text-white drop-shadow"
                />
              ) : null}
            </Cmdk.Item>
          ))}
        </Cmdk.Group>
      ))}

      {loading && !needsSetup ? (
        <div aria-hidden="true">
          <p className="px-2 pt-2 pb-2 text-xs font-medium text-muted-foreground">Photos</p>
          <div className="grid grid-cols-4 gap-4 px-2 pb-1">
            {Array.from({ length: SKELETON_PHOTOS }, (_, index) => (
              <div key={index} className="aspect-square animate-pulse rounded-lg bg-muted/60" />
            ))}
          </div>
        </div>
      ) : null}

      {needsSetup ? (
        <Cmdk.Group heading="Photos" className={groupClass}>
          <Cmdk.Item value="setup" onSelect={onSelect("setup")} className={itemClass}>
            <Search aria-hidden="true" className={iconClass} />
            Set up AI Search
            <OpenMark />
          </Cmdk.Item>
        </Cmdk.Group>
      ) : null}

      {answer?.error && typed ? (
        <p className="px-3 py-3 text-[13px] text-destructive">
          Search didn't work: {answer.error.message}
        </p>
      ) : null}

      {groups.map((group, index) => (
        <div key={group.heading}>
          {index > 0 ? <div className="mx-2 my-1.5 h-px bg-border/60" /> : null}
          <Cmdk.Group
            heading={
              <span className="flex min-w-0 items-center justify-between gap-4">
                <span className="shrink-0">{group.heading}</span>
                <span className="min-w-0 truncate font-normal text-muted-foreground/70">
                  {group.subject}
                </span>
              </span>
            }
            className={groupClass}
          >
            {group.commands.map((command) => {
              const active = step?.source === "command" && step.value === command.id;
              return (
                <div key={command.id}>
                  {/* Keep cmdk's registration while the row is edited so cancelling
                    restores this command's highlight instead of selecting a sibling. */}
                  <Cmdk.Item
                    value={command.id}
                    aria-hidden={active || undefined}
                    style={active ? { display: "none" } : undefined}
                    onSelect={onSelect(command.id)}
                    className={itemClass}
                  >
                    <command.icon aria-hidden="true" className={cn(iconClass, "text-current")} />
                    <span className="truncate">{command.label}</span>
                    {command.keys ? (
                      <Shortcut
                        keys={command.keys}
                        className={cn(
                          "ml-auto",
                          // The button takes the keys' place on the highlighted row.
                          leadsOn(command) && "group-data-[selected=true]/item:hidden",
                        )}
                      />
                    ) : null}
                    {leadsOn(command) ? <OpenMark /> : null}
                  </Cmdk.Item>
                  {active ? (
                    <PaletteActionStep step={step.action} back={onBack} close={close} />
                  ) : null}
                </div>
              );
            })}
          </Cmdk.Group>
        </div>
      ))}

      {nothing && mode === "search" && typed ? (
        // The same empty state as the folder search (2026-12-10).
        <SearchEmptyState
          waiting={answer?.photos?.coverage.waiting ?? 0}
          note={colored ? noColorsNote(answer!) : undefined}
          titleAs="p"
          className="px-3 pt-9 pb-10"
        />
      ) : nothing ? (
        <p className="px-3 py-10 text-center text-[14px] text-muted-foreground">
          {mode === "search" ? "No results available." : "Nothing found."}
        </p>
      ) : null}
    </Cmdk.List>
  );
}
