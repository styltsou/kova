import { formatBytes } from "@/lib/format";
import type { InstallProgress, SearchModel } from "@/types/search";
import { percent } from "@/features/search/settings/percent";

type ModelStatusKind = "installed" | "indexing" | "downloading" | "partial" | "damaged" | "absent";

export const MODEL_LOOK: Record<ModelStatusKind, { label: string; dot: string }> = {
  installed: { label: "Installed", dot: "bg-emerald-500" },
  indexing: { label: "Switching to this model", dot: "bg-kova-accent animate-pulse" },
  downloading: { label: "Downloading", dot: "bg-kova-accent animate-pulse" },
  partial: { label: "Download incomplete", dot: "bg-amber-500" },
  damaged: { label: "Damaged", dot: "bg-destructive" },
  absent: { label: "Not downloaded", dot: "bg-muted-foreground/60" },
};

interface ModelStatus {
  kind: ModelStatusKind;
  /** The line under the name, on the left. */
  detail: string;
  /** The size, on the right of the detail line. */
  size: string | null;
  /** Percent downloaded or indexed, when a bar should show. */
  progress: number | null;
}

/** What a search model's row says; `install` is its running download, if any. */
export function modelStatus(model: SearchModel, install: InstallProgress | null): ModelStatus {
  if (install) {
    const detail =
      install.phase === "verifying"
        ? "Checking the download…"
        : install.phase === "activating"
          ? "Finishing…"
          : install.totalBytes > 0
            ? `Downloading ${formatBytes(install.doneBytes)} of ${formatBytes(install.totalBytes)}`
            : "Downloading…";
    const progress =
      install.phase === "downloading" && install.totalBytes > 0
        ? percent(install.doneBytes, install.totalBytes)
        : null;
    return { kind: "downloading", detail, size: null, progress };
  }
  if (model.role === "incoming" && model.state === "installed") {
    const p = model.progress;
    const done = p ? p.ready + p.unusable : 0;
    if (!p || p.total === 0) {
      return {
        kind: "indexing",
        detail: "Waiting to index your photos",
        size: null,
        progress: null,
      };
    }
    return {
      kind: "indexing",
      detail: `Indexing ${done.toLocaleString()} of ${p.total.toLocaleString()} photos`,
      size: null,
      progress: percent(done, p.total),
    };
  }
  switch (model.state) {
    case "installed":
      return {
        kind: "installed",
        detail: model.summary,
        size: formatBytes(model.sizeBytes),
        progress: null,
      };
    case "partial":
      return {
        kind: "partial",
        detail: `Download incomplete: ${formatBytes(model.downloadedBytes)} of ${formatBytes(model.sizeBytes)}`,
        size: null,
        progress: null,
      };
    case "damaged":
      return {
        kind: "damaged",
        detail: "Damaged: download it again to repair it",
        size: null,
        progress: null,
      };
    default:
      return {
        kind: "absent",
        detail: model.summary,
        size: `${formatBytes(model.sizeBytes)} download`,
        progress: null,
      };
  }
}
