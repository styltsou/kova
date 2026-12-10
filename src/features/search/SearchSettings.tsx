import { useState } from "react";
import { Folder, FolderMinus, FolderPlus } from "lucide-react";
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
import { basename, formatBytes, formatCount, formatDateTime } from "@/lib/format";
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
import type {
  FolderCoverage,
  InstallProgress,
  SearchActivity,
  SearchFolder,
  SearchStatus,
} from "@/types/search";

async function act(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  } finally {
    refreshSearchStatus();
  }
}

/** What the worker is doing, in words (local-retrieval.md §6). */
export function activityText(activity: SearchActivity, installing: boolean): string {
  if (installing) return "Downloading the search model";
  if (activity.runtime === "failed") return "The search model couldn't be loaded";
  if (activity.paused) return "Paused";
  const progress = activity.progress;
  if (!progress) return "Up to date";
  if (progress.stage === "checking") return "Checking for changes…";
  if (progress.stage === "identifying") return "Looking at new and changed photos…";
  return progress.total !== null
    ? `Preparing photos: ${progress.ready.toLocaleString()} of ${progress.total.toLocaleString()} ready`
    : `Preparing photos: ${progress.ready.toLocaleString()} ready`;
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
  const overall =
    progress?.stage === "embedding" && progress.total !== null
      ? percent(progress.ready, progress.total)
      : null;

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

      <SettingsGroup title="Preparing photos">
        <SettingsRow
          label={<span role="status">{activityText(activity, install !== null)}</span>}
          description={
            <>
              {formatCount(coverage.searched, "photo")} ready to search
              {coverage.waiting > 0 ? ` · ${coverage.waiting.toLocaleString()} waiting` : ""}
              {coverage.unusable > 0
                ? ` · ${coverage.unusable.toLocaleString()} couldn't be prepared`
                : ""}
            </>
          }
        >
          <span className="flex items-center gap-2">
            <button
              type="button"
              className={settingsButton}
              disabled={model.state !== "installed"}
              onClick={() => void act(searchCheckNow)}
            >
              Check for changes
            </button>
            <button
              type="button"
              className={settingsButton}
              onClick={() => void act(() => searchSetPaused(!activity.paused))}
            >
              {activity.paused ? "Resume" : "Pause"}
            </button>
          </span>
        </SettingsRow>
        {working ? (
          <SettingsBlock className="pt-0">
            <Progress aria-label="Preparing photos" value={overall} />
          </SettingsBlock>
        ) : null}
        {activity.lastError ? (
          <SettingsBlock>
            <p role="alert" className={settingsError}>
              {activity.lastError}
            </p>
          </SettingsBlock>
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        title="Searchable folders"
        action={
          <button
            type="button"
            className={settingsButton}
            onClick={() =>
              void act(async () => {
                const path = await chooseFolder();
                if (path) await searchAddFolder(path);
              })
            }
          >
            <FolderPlus aria-hidden="true" />
            Add folder…
          </button>
        }
        footer="Removing a folder forgets what was prepared for it. Your photos are never changed."
      >
        <ul aria-label="Searchable folders" className="divide-y divide-border/70">
          {status.folders.length === 0 ? (
            <li className={cn(settingsHint, "px-5 py-4")}>
              No folders yet. Add one to search its photos.
            </li>
          ) : null}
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

function FolderRow({ folder, info, working, paused }: FolderRowProps) {
  const unavailable = info?.state === "unavailable";
  const photos = info?.photos ?? 0;
  const done = (info?.ready ?? 0) + (info?.unusable ?? 0);
  const waiting = Math.max(0, photos - done);
  const showBar = !unavailable && waiting > 0;

  let state: string;
  if (unavailable) {
    state = "Unavailable: it may be on a drive that isn't connected";
  } else if (showBar) {
    const count = `${(info?.ready ?? 0).toLocaleString()} of ${photos.toLocaleString()} ready`;
    state = paused
      ? `Paused · ${count}`
      : working
        ? `Preparing · ${count}`
        : `${count} · ${waiting.toLocaleString()} waiting`;
  } else if (info?.lastCompleteCheckMs) {
    state = `${formatCount(photos, "photo")} · checked ${formatDateTime(info.lastCompleteCheckMs)}${
      info.lastCheckIncomplete ? ", the latest check didn't finish" : ""
    }`;
  } else {
    state = "Not checked yet";
  }

  return (
    <li className="flex items-start gap-3.5 px-5 py-4">
      <Folder
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-5 shrink-0",
          unavailable ? "text-muted-foreground/60" : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-6 font-medium">{basename(folder.path)}</div>
        <div className={cn(settingsHint, "truncate")} title={folder.path}>
          {folder.path}
        </div>
        {showBar ? (
          <Progress
            aria-label={`${basename(folder.path)} progress`}
            className="mt-2"
            value={percent(info?.ready ?? 0, photos)}
          />
        ) : null}
        <div className={cn(settingsHint, "mt-1")} role={showBar ? "status" : undefined}>
          {state}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Tip label="Remove from AI Search">
          <button
            type="button"
            aria-label={`Remove ${folder.path} from AI Search`}
            className={settingsDangerIconButton}
            onClick={() => void act(() => searchRemoveFolder(folder.path))}
          >
            <FolderMinus />
          </button>
        </Tip>
      </div>
    </li>
  );
}
