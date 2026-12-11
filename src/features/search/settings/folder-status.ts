import { formatCount, formatSince } from "@/lib/format";
import type { FolderCoverage } from "@/types/search";
import { percent } from "@/features/search/settings/percent";

type FolderStatusKind =
  "ready" | "indexing" | "paused" | "outdated" | "incomplete" | "unavailable" | "new";

export const STATUS_LOOK: Record<FolderStatusKind, { label: string; dot: string }> = {
  ready: { label: "Up to date", dot: "bg-emerald-500" },
  indexing: { label: "Indexing", dot: "bg-kova-accent animate-pulse" },
  paused: { label: "Paused", dot: "bg-muted-foreground/60" },
  outdated: { label: "Out of date", dot: "bg-amber-500" },
  incomplete: { label: "Incomplete", dot: "bg-amber-500" },
  unavailable: { label: "Unavailable", dot: "bg-destructive" },
  new: { label: "Not indexed yet", dot: "bg-muted-foreground/60" },
};

interface FolderStatus {
  kind: FolderStatusKind;
  /** The line under the path, on the left. */
  detail: string;
  /** When it was last fully updated, on the right of the detail line. */
  updated: string | null;
  /** Percent indexed, when a bar should show. */
  progress: number | null;
}

/** What a searchable folder's row says, most important state first. */
export function folderStatus(
  info: FolderCoverage | undefined,
  working: boolean,
  paused: boolean,
  nowMs: number = Date.now(),
): FolderStatus {
  const updated = info?.lastCompleteCheckMs
    ? `Updated ${formatSince(info.lastCompleteCheckMs, nowMs)}`
    : null;
  if (info?.state === "unavailable") {
    return {
      kind: "unavailable",
      detail:
        "Kova can't find this folder. It may be on a drive that isn't connected. Search skips its photos until it's back.",
      updated: null,
      progress: null,
    };
  }
  const photos = info?.photos ?? 0;
  const ready = info?.ready ?? 0;
  const unusable = info?.unusable ?? 0;
  const waiting = Math.max(0, photos - ready - unusable);
  const failedNote = unusable > 0 ? ` · ${unusable.toLocaleString()} couldn't be indexed` : "";
  if (waiting > 0) {
    const counted = `${ready.toLocaleString()} of ${photos.toLocaleString()} photos indexed${failedNote}`;
    const progress = percent(ready, photos);
    if (paused) return { kind: "paused", detail: counted, updated, progress };
    if (working) return { kind: "indexing", detail: counted, updated, progress };
    return {
      kind: "outdated",
      detail: `${formatCount(waiting, "new or changed photo")} waiting${failedNote}`,
      updated,
      progress: null,
    };
  }
  if (info?.lastCheckIncomplete) {
    return {
      kind: "incomplete",
      detail: "Kova couldn't read some subfolders, or the folder has more photos than Kova indexes",
      updated,
      progress: null,
    };
  }
  if (!info?.lastCompleteCheckMs) {
    return working
      ? { kind: "indexing", detail: "Looking for photos…", updated: null, progress: null }
      : { kind: "new", detail: "Not checked yet", updated: null, progress: null };
  }
  return {
    kind: "ready",
    detail: `${formatCount(photos, "photo")}${failedNote}`,
    updated,
    progress: null,
  };
}
