import { useState } from "react";
import { FolderMinus, Pause, Play, Plus, RefreshCw } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  settingsButton,
  settingsDangerButton,
  settingsError,
  settingsDangerIconButton,
  settingsHint,
  settingsIconButton,
} from "@/app/settings-ui";
import { chooseFolder } from "@/lib/dialog";
import {
  errorMessage,
  searchAddFolder,
  searchCheckNow,
  searchRemoveFolder,
  searchRemoveModel,
  searchSetPaused,
} from "@/lib/bindings";
import { basename, formatBytes, formatCount, formatSince } from "@/lib/format";
import { cn } from "@/lib/utils";
import { cancelModelInstall, installSearchModel } from "@/features/search/install";
import { useSearchStore } from "@/features/search/search-store";
import {
  refreshSearchStatus,
  useInstallStore,
  useSearchStatus,
} from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { useUIStore } from "@/stores/ui-store";
import type { FolderCoverage, InstallProgress, SearchFolder, SearchStatus } from "@/types/search";

async function act(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  } finally {
    refreshSearchStatus();
  }
}

function modelText(status: SearchStatus, install: InstallProgress | null): string {
  const model = status.model;
  if (install) {
    if (install.phase === "verifying") return "Checking the download…";
    if (install.phase === "activating") return "Finishing…";
    return install.totalBytes > 0
      ? `Downloading ${formatBytes(install.doneBytes)} of ${formatBytes(install.totalBytes)}`
      : "Downloading…";
  }
  switch (model.state) {
    case "installed":
      return `${formatBytes(model.sizeBytes)}, installed`;
    case "partial":
      return `Download incomplete (${formatBytes(model.downloadedBytes)} of ${formatBytes(model.sizeBytes)})`;
    case "damaged":
      return "Damaged: download it again to repair it";
    default:
      return `${formatBytes(model.sizeBytes)}, not downloaded`;
  }
}

function percent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

/** Settings → Photo search. */
export function SearchSettings() {
  const statusQuery = useSearchStatus();
  const status = statusQuery.data;
  const install = useInstallStore((state) => state.progress);
  const installError = useInstallStore((state) => state.error);
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (statusQuery.isError) {
    return <p className={settingsHint}>{errorMessage(statusQuery.error)}</p>;
  }
  if (!status) {
    return <p className={settingsHint}>Loading…</p>;
  }

  const model = status.model;
  const activity = status.activity;
  const coverage = status.coverage;
  const notSetUp = status.folders.length === 0 && model.state !== "installed" && !install;

  if (notSetUp) {
    return (
      <SettingsGroup>
        <SettingsRow
          label="Find photos by describing them"
          description="Search runs on this computer and is off until you set it up."
        >
          <button
            type="button"
            className={settingsButton}
            onClick={() => {
              useUIStore.getState().setSettingsOpen(false);
              useSearchStore.getState().setSetupOpen(true);
            }}
          >
            Set up AI Search…
          </button>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  const progress = activity.progress;
  const working = progress !== null && !activity.paused && install === null;
  // The scan before indexing: nothing is known per folder yet, so only the refresh icon shows it.
  const checking = working && progress.stage !== "embedding";
  const canCheck = model.state === "installed" && !activity.paused && !working;
  const checkLabel = checking
    ? "Updating index…"
    : activity.paused
      ? "Resume indexing to update the index"
      : working
        ? "Indexing…"
        : "Update index";

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="Search model">
        <SettingsRow
          label={model.label}
          description={<span role="status">{modelText(status, install)}</span>}
        >
          {install ? (
            <button type="button" className={settingsButton} onClick={cancelModelInstall}>
              Cancel
            </button>
          ) : model.state !== "installed" ? (
            <button
              type="button"
              className={settingsButton}
              onClick={() => void installSearchModel()}
            >
              {model.state === "partial" ? "Resume download" : "Download"}
            </button>
          ) : confirmRemove ? (
            <span className="flex items-center gap-2">
              <button
                type="button"
                className={settingsDangerButton}
                onClick={() => {
                  setConfirmRemove(false);
                  useSearchStore.getState().leave(false);
                  void act(searchRemoveModel);
                }}
              >
                Remove
              </button>
              <button
                type="button"
                className={settingsButton}
                onClick={() => setConfirmRemove(false)}
              >
                Keep
              </button>
            </span>
          ) : (
            <button type="button" className={settingsButton} onClick={() => setConfirmRemove(true)}>
              Remove model…
            </button>
          )}
        </SettingsRow>
        {install && install.totalBytes > 0 ? (
          <SettingsBlock className="pt-0">
            <Progress
              aria-label="Model download"
              value={percent(install.doneBytes, install.totalBytes)}
            />
          </SettingsBlock>
        ) : null}
        {confirmRemove || installError || activity.runtimeError ? (
          <SettingsBlock className="flex flex-col gap-1">
            {confirmRemove ? (
              <p className={settingsHint}>
                Removes the model and everything prepared for search. Your photos and folder choices
                are kept; search needs the model again before it works.
              </p>
            ) : null}
            {installError ? (
              <p role="alert" className={settingsError}>
                {installError}
              </p>
            ) : null}
            {activity.runtimeError ? (
              <p role="alert" className={settingsError}>
                {activity.runtimeError}
              </p>
            ) : null}
          </SettingsBlock>
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        title="Searchable folders"
        action={
          <span className="flex items-center gap-0.5">
            <Tip label={checkLabel}>
              <button
                type="button"
                aria-label={checkLabel}
                aria-disabled={!canCheck}
                className={settingsIconButton}
                onClick={() => {
                  if (canCheck) void act(searchCheckNow);
                }}
              >
                <RefreshCw className={cn(checking && "animate-spin")} />
              </button>
            </Tip>
            <Tip label={activity.paused ? "Resume indexing" : "Pause indexing"}>
              <button
                type="button"
                aria-label={activity.paused ? "Resume indexing" : "Pause indexing"}
                className={settingsIconButton}
                onClick={() => void act(() => searchSetPaused(!activity.paused))}
              >
                {activity.paused ? <Play /> : <Pause />}
              </button>
            </Tip>
          </span>
        }
        description={
          <>
            Kova indexes the photos in these folders. Removing a folder deletes its index. Your
            photos are never changed.
            {activity.lastError ? (
              <span role="alert" className={cn(settingsError, "mt-1 block")}>
                {activity.lastError}
              </span>
            ) : null}
          </>
        }
      >
        {status.folders.length > 0 ? (
          <ul aria-label="Searchable folders" className="divide-y divide-border/70">
            {status.folders.map((folder) => (
              <FolderRow
                key={folder.path}
                folder={folder}
                info={coverage.folders.find((entry) => entry.path === folder.path)}
                working={working}
                paused={activity.paused}
              />
            ))}
          </ul>
        ) : null}
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-b-lg px-5 py-3 text-left text-sm text-muted-foreground transition-colors outline-none first:rounded-t-lg hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset [&_svg]:size-4"
          onClick={() =>
            void act(async () => {
              const path = await chooseFolder();
              if (path) await searchAddFolder(path);
            })
          }
        >
          <Plus aria-hidden="true" />
          Add folder…
        </button>
      </SettingsGroup>
    </div>
  );
}

interface FolderRowProps {
  folder: SearchFolder;
  info: FolderCoverage | undefined;
  /** A preparation pass is running. */
  working: boolean;
  /** All preparation is paused. */
  paused: boolean;
}

type FolderStatusKind =
  "ready" | "indexing" | "paused" | "outdated" | "incomplete" | "unavailable" | "new";

const STATUS_LOOK: Record<FolderStatusKind, { label: string; dot: string }> = {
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

function FolderRow({ folder, info, working, paused }: FolderRowProps) {
  const status = folderStatus(info, working, paused);
  const look = STATUS_LOOK[status.kind];
  const name = basename(folder.path);

  return (
    <li className="px-5 py-3.5">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-sm leading-6 font-medium">{name}</span>
          <Tip label={look.label}>
            <span
              role="img"
              aria-label={`${name}: ${look.label}`}
              className={cn("size-2 shrink-0 rounded-full", look.dot)}
            />
          </Tip>
        </div>
        <Tip label="Remove from AI Search">
          <button
            type="button"
            aria-label={`Remove ${folder.path} from AI Search`}
            className={cn(settingsDangerIconButton, "-my-1.5 -mr-2")}
            onClick={() => void act(() => searchRemoveFolder(folder.path))}
          >
            <FolderMinus />
          </button>
        </Tip>
      </div>
      <div className="truncate text-xs leading-5 text-muted-foreground" title={folder.path}>
        {folder.path}
      </div>
      {status.progress !== null ? (
        <Progress aria-label={`${name} progress`} className="mt-2.5" value={status.progress} />
      ) : null}
      <div className={cn(settingsHint, "mt-1.5 flex items-baseline justify-between gap-4")}>
        <span className="min-w-0">{status.detail}</span>
        {status.updated ? <span className="shrink-0">{status.updated}</span> : null}
      </div>
    </li>
  );
}
