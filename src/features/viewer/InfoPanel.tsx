import type { ReactNode } from "react";
import { FolderSearch } from "lucide-react";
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

interface InfoPanelProps {
  open: boolean;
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
  open,
  entry,
  meta,
  details,
  copied,
  onCopyPath,
  copyIcon,
}: InfoPanelProps) {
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
    if (relative === "") store.closeViewer();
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
        ["Modified", formatDateTime(entry.modifiedAtMs)],
        [
          "Folder",
          relative === null ? (
            directoryName
          ) : (
            <button
              type="button"
              onClick={openDirectory}
              className="rounded-sm text-left break-words text-kova-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {relative === "" ? directoryName : relative.split("/").join(" › ")}
            </button>
          ),
        ],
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
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        // A floating card, inset from the edges like the viewer's other controls. Its width and
        // inset are mirrored by `INFO_SHIFT` in `Viewer`, which moves the controls out of its way.
        GLASS,
        "absolute top-3 right-3 bottom-3 z-10 w-80 max-w-[calc(100%-1.5rem)] cursor-default overflow-y-auto rounded-xl px-5 py-5",
        "transition-transform duration-200 ease-out motion-reduce:transition-none",
        open ? "translate-x-0" : "translate-x-[calc(100%+1rem)]",
      )}
    >
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Details
      </h2>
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
            <dd className="mt-0.5 break-all">{entry.path}</dd>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onCopyPath}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
              >
                {copyIcon}
                {copied ? "Copied" : "Copy path"}
              </button>
              <button
                type="button"
                onClick={() => showInFiles(entry.path)}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
              >
                <FolderSearch className="size-3.5" aria-hidden="true" />
                Show in Files
              </button>
            </div>
          </div>
        ) : null}
      </dl>
    </aside>
  );
}
