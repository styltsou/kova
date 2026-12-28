import type { ReactNode } from "react";
import { Check, FilePen, FolderSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { ColorSwatches } from "@/features/viewer/ColorSwatches";
import { GLASS } from "@/lib/glass";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, reveal } from "@/lib/bindings";
import {
  basename,
  formatAperture,
  formatBytes,
  formatCamera,
  formatDateTime,
  formatDuration,
  formatFocalLength,
  formatShutter,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import type { ExifDetails, FileEntry, ImageMeta } from "@/types/gallery";

const CODEC_LABELS: Record<string, string> = {
  h264: "H.264",
  hevc: "HEVC (H.265)",
  vp8: "VP8",
  vp9: "VP9",
  av1: "AV1",
};

const ICON_BUTTON =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60";

interface InfoPanelProps {
  onBackToGrid: () => void;
  open: boolean;
  editing?: boolean;
  /** The edit transition is moving the panel: match the photo's 160 ms. */
  fast?: boolean;
  entry: FileEntry | undefined;
  meta: ImageMeta | undefined;
  details: ExifDetails | undefined;
  copied: boolean;
  onCopyPath: () => void;
  copyIcon: ReactNode;
}

/**
 * File facts from the listing and metadata cache, plus camera, lens and exposure details read
 * from EXIF on demand. Fields the file does not have are simply not shown.
 */
export function InfoPanel({
  onBackToGrid,
  open: requested,
  editing = false,
  fast = false,
  entry,
  meta,
  details,
  copied,
  onCopyPath,
  copyIcon,
}: InfoPanelProps) {
  const open = requested && !editing;
  // All photos entries carry their folder relative to the open one; Folders entries do not.
  const relative =
    entry && "folder" in entry && typeof entry.folder === "string" ? entry.folder : null;
  const directory = entry ? entry.path.slice(0, entry.path.length - entry.name.length - 1) : "";
  const directoryName = basename(directory) || "/";

  const showInFiles = (path: string) => {
    reveal(path).catch((error: unknown) => {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    });
  };

  const openDirectory = () => {
    const store = useUIStore.getState();
    // The open folder's own photos are already on show: just return to the grid.
    if (relative === "") onBackToGrid();
    else store.navigateTo(directory);
  };

  const video = entry !== undefined && isVideoKind(entry.kind);
  const rows: Array<[string, ReactNode]> = entry
    ? [
        ["Name", entry.name],
        ["Dimensions", meta ? `${meta.width} × ${meta.height}` : "—"],
        ...(video
          ? ([
              ["Duration", meta?.durationMs != null ? formatDuration(meta.durationMs) : "—"],
              ...(meta?.codec ? [["Codec", CODEC_LABELS[meta.codec] ?? meta.codec]] : []),
            ] as Array<[string, ReactNode]>)
          : []),
        ["Size", formatBytes(entry.size)],
        [
          video ? "Recorded" : "Date taken",
          meta?.dateTakenMs != null ? formatDateTime(meta.dateTakenMs) : "—",
        ],
        // Only All photos needs it: there the breadcrumb does not name the photo's folder, and the
        // row opens it. In Folders it would repeat the breadcrumb and the path.
        ...(relative === null
          ? []
          : ([
              [
                "Folder",
                <button
                  type="button"
                  onClick={openDirectory}
                  className="rounded-sm text-left break-words text-kova-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  {relative === "" ? directoryName : relative.split("/").join(" › ")}
                </button>,
              ],
            ] as Array<[string, ReactNode]>)),
      ]
    : [];

  const camera = details && !video ? formatCamera(details.make, details.model) : null;
  const exposure: Array<[string, string]> =
    details && !video
      ? [
          ["Camera", camera],
          ["Lens", details.lens],
          ["Focal length", details.focalLengthMm ? formatFocalLength(details.focalLengthMm) : null],
          ["Aperture", details.aperture ? formatAperture(details.aperture) : null],
          ["Shutter", details.exposureTime ? formatShutter(details.exposureTime) : null],
          ["ISO", details.iso ? `ISO ${details.iso}` : null],
        ].flatMap(([label, value]) => (value && label ? [[label, value] as [string, string]] : []))
      : [];

  return (
    <aside
      aria-label={video ? "Video info" : "Image info"}
      inert={!open}
      aria-hidden={!open}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        // A floating card, inset from the edges like the viewer's other controls. Its width and
        // inset are mirrored by `INFO_SHIFT` in `Viewer`, which moves the controls out of its way.
        GLASS,
        "absolute top-3 right-3 bottom-3 z-10 flex w-80 max-w-[calc(100%-1.5rem)] cursor-default flex-col overflow-y-auto rounded-xl px-5 pt-3 pb-4",
        // The info toggle moves with the rail (200 ms); the edit transition matches the photo.
        "viewer-chrome transition-transform ease-out motion-reduce:transition-none",
        fast ? "duration-[160ms]" : "duration-200",
        open ? "translate-x-0" : "translate-x-[calc(100%+1rem)]",
      )}
    >
      {/* Every edge inset is 20 px: the 32 px header row starts 12 px down, so the title's line
          and the folder icon begin 20 px from the top, and the button sits 8 px into the right
          padding so its icon is 20 px from the right edge too. The icon has 8 px of room on
          every side. */}
      <div className="flex h-8 shrink-0 items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Details
        </h2>
        {entry ? (
          <Tip label="Show in Files" side="left">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Show in Files"
              onClick={() => showInFiles(entry.path)}
              // The theme's grey hover all but vanishes on the glass card: a 14% layer of the text
              // colour shows on any backdrop, as on the viewer's floating controls.
              className="-mr-2 text-muted-foreground hover:bg-foreground/14 aria-expanded:bg-foreground/14 dark:hover:bg-foreground/14"
            >
              <FolderSearch aria-hidden="true" />
            </Button>
          </Tip>
        ) : null}
      </div>
      <dl className="mt-3 space-y-3 text-[13px]">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 break-words">{value}</dd>
          </div>
        ))}
        {exposure.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 break-words">{value}</dd>
          </div>
        ))}
        {entry ? (
          <div>
            <dt className="text-[11px] text-muted-foreground">Path</dt>
            <dd className="mt-0.5 break-all">
              {entry.path}
              <Tip label={copied ? "Copied" : "Copy path"} side="bottom">
                <button
                  type="button"
                  aria-label={copied ? "Copied" : "Copy path"}
                  onClick={onCopyPath}
                  className={ICON_BUTTON + " ml-1 align-middle"}
                >
                  {copied ? <Check className="size-3.5" aria-hidden="true" /> : copyIcon}
                </button>
              </Tip>
            </dd>
          </div>
        ) : null}
        {entry && !video ? <ColorSwatches key={entry.path} entry={entry} enabled={open} /> : null}
      </dl>
      {entry ? (
        // A quiet footer at the bottom of the card: when the file last changed says the least
        // about the photo itself. An icon stands for the word; the tooltip and screen readers say it.
        // The card's 16 px bottom padding plus the space under the 11 px text in its 16 px line puts
        // the visible text about 20 px from the bottom edge, as it is from the left.
        <footer className="mt-auto shrink-0 pt-6">
          <Tip label="Modified" side="top">
            <p
              tabIndex={0}
              className="inline-flex items-center gap-1.5 rounded-sm text-[11px] leading-4 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <FilePen className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="sr-only">Modified </span>
              {formatDateTime(entry.modifiedAtMs)}
            </p>
          </Tip>
        </footer>
      ) : null}
    </aside>
  );
}
