import { useState, type ReactNode } from "react";
import { FolderMinus, Pause, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import {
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
import type { FolderCoverage, InstallProgress, SearchFolder, SearchModel } from "@/types/search";

async function act(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  } finally {
    refreshSearchStatus();
  }
}

function percent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

/** Settings → AI Search. */
export function SearchSettings() {
  const statusQuery = useSearchStatus();
  const status = statusQuery.data;
  const install = useInstallStore((state) => state.progress);
  const installError = useInstallStore((state) => state.error);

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
        <ul aria-label="Search models" className="divide-y divide-border/70">
          {status.models.map((entry) => (
            <ModelRow
              key={entry.id}
              model={entry}
              install={entry.active ? install : null}
              error={entry.active ? (installError ?? activity.runtimeError) : null}
            />
          ))}
        </ul>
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

type ModelStatusKind = "installed" | "downloading" | "partial" | "damaged" | "absent";

const MODEL_LOOK: Record<ModelStatusKind, { label: string; dot: string }> = {
  installed: { label: "Installed", dot: "bg-emerald-500" },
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
  /** Percent downloaded, when a bar should show. */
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

interface ModelRowProps {
  model: SearchModel;
  /** The running download, when it is this model's. */
  install: InstallProgress | null;
  /** The last download or loading error, when it is this model's. */
  error: string | null;
}

function ModelRow({ model, install, error }: ModelRowProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const status = modelStatus(model, install);
  const look = MODEL_LOOK[status.kind];
  const confirming = confirmRemove && model.state === "installed" && !install;

  // Only the model search uses can be downloaded or removed: there is no switching yet.
  let action: ReactNode = null;
  if (model.active && install) {
    action = (
      <button type="button" className={cn(settingsButton, "-my-1.5")} onClick={cancelModelInstall}>
        Cancel
      </button>
    );
  } else if (model.active && model.state !== "installed") {
    action = (
      <button
        type="button"
        className={cn(settingsButton, "-my-1.5")}
        onClick={() => void installSearchModel()}
      >
        {model.state === "partial" ? "Resume download" : "Download"}
      </button>
    );
  } else if (model.active && confirming) {
    action = (
      <span className="-my-1.5 flex items-center gap-2">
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
        <button type="button" className={settingsButton} onClick={() => setConfirmRemove(false)}>
          Keep
        </button>
      </span>
    );
  } else if (model.active) {
    action = (
      <Tip label="Remove model">
        <button
          type="button"
          aria-label={`Remove ${model.name}`}
          className={cn(settingsDangerIconButton, "-my-1.5 -mr-2")}
          onClick={() => setConfirmRemove(true)}
        >
          <Trash2 />
        </button>
      </Tip>
    );
  }

  return (
    <li className="px-5 py-3.5">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-sm leading-6 font-medium">{model.name}</span>
          <Tip label={look.label}>
            <span
              role="img"
              aria-label={`${model.name}: ${look.label}`}
              className={cn("size-2 shrink-0 rounded-full", look.dot)}
            />
          </Tip>
        </div>
        {action}
      </div>
      {status.progress !== null ? (
        <Progress
          aria-label={`${model.name} download`}
          className="mt-2.5"
          value={status.progress}
        />
      ) : null}
      <div
        className={cn(
          settingsHint,
          status.progress !== null ? "mt-1.5" : "mt-0.5",
          "flex items-baseline justify-between gap-4",
        )}
      >
        <span className="min-w-0" role={model.active ? "status" : undefined}>
          {confirming
            ? "Deletes the model and its index. Your photos and folder choices are kept."
            : status.detail}
        </span>
        {status.size && !confirming ? <span className="shrink-0">{status.size}</span> : null}
      </div>
      {error ? (
        <p role="alert" className={cn(settingsError, "mt-1")}>
          {error}
        </p>
      ) : null}
    </li>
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
