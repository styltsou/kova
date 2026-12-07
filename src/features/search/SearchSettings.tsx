import { useState, type ReactNode } from "react";
import { FolderPlus, Pause, Play, Trash2 } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { chooseFolder } from "@/lib/dialog";
import {
  errorMessage,
  searchAddFolder,
  searchCheckNow,
  searchRemoveFolder,
  searchRemoveModel,
  searchSetFolderPaused,
  searchSetPaused,
} from "@/lib/bindings";
import { formatBytes, formatCount, formatDateTime } from "@/lib/format";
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
import type { InstallProgress, SearchActivity, SearchStatus } from "@/types/search";

const smallButton = cn(
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium transition-colors hover:bg-foreground/[0.06]",
  "disabled:pointer-events-none disabled:opacity-50",
);
const rowIconButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground [&_svg]:size-3.5";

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

/** Settings → Photo search. */
export function SearchSettings() {
  const statusQuery = useSearchStatus();
  const status = statusQuery.data;
  const install = useInstallStore((state) => state.progress);
  const installError = useInstallStore((state) => state.error);
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (statusQuery.isError) {
    return (
      <Section>
        <p className="text-xs text-muted-foreground">{errorMessage(statusQuery.error)}</p>
      </Section>
    );
  }
  if (!status) {
    return (
      <Section>
        <p className="text-xs text-muted-foreground">Loading…</p>
      </Section>
    );
  }

  const model = status.model;
  const activity = status.activity;
  const coverage = status.coverage;
  const notSetUp = status.folders.length === 0 && model.state !== "installed" && !install;

  if (notSetUp) {
    return (
      <Section>
        <p className="text-xs leading-5 text-muted-foreground">
          Find photos by describing them. Search runs on this computer and is off until you set it
          up.
        </p>
        <button
          type="button"
          className={cn(smallButton, "mt-2")}
          onClick={() => {
            useUIStore.getState().setSettingsOpen(false);
            useSearchStore.getState().setSetupOpen(true);
          }}
        >
          Set up photo search…
        </button>
      </Section>
    );
  }

  return (
    <Section>
      <div className="flex flex-col gap-3">
        <div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs">{model.label}</span>
            {install ? (
              <button type="button" className={smallButton} onClick={cancelModelInstall}>
                Cancel
              </button>
            ) : model.state !== "installed" ? (
              <button
                type="button"
                className={smallButton}
                onClick={() => void installSearchModel()}
              >
                {model.state === "partial" ? "Resume download" : "Download"}
              </button>
            ) : confirmRemove ? (
              <span className="flex items-center gap-1.5">
                <button
                  type="button"
                  className={cn(smallButton, "border-destructive/40 text-destructive")}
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
                  className={smallButton}
                  onClick={() => setConfirmRemove(false)}
                >
                  Keep
                </button>
              </span>
            ) : (
              <button type="button" className={smallButton} onClick={() => setConfirmRemove(true)}>
                Remove model…
              </button>
            )}
          </div>
          <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground" role="status">
            {modelText(status, install)}
          </p>
          {confirmRemove ? (
            <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
              Removes the model and everything prepared for search. Your photos and folder choices
              are kept; search needs the model again before it works.
            </p>
          ) : null}
          {installError ? (
            <p role="alert" className="mt-1 text-[11px] leading-4 text-destructive">
              {installError}
            </p>
          ) : null}
          {activity.runtimeError ? (
            <p role="alert" className="mt-1 text-[11px] leading-4 text-destructive">
              {activity.runtimeError}
            </p>
          ) : null}
        </div>

        <div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs" role="status">
              {activityText(activity, install !== null)}
            </span>
            <span className="flex items-center gap-1.5">
              <button
                type="button"
                className={smallButton}
                disabled={model.state !== "installed"}
                onClick={() => void act(searchCheckNow)}
              >
                Check for changes
              </button>
              <button
                type="button"
                className={smallButton}
                onClick={() => void act(() => searchSetPaused(!activity.paused))}
              >
                {activity.paused ? "Resume" : "Pause"}
              </button>
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
            {formatCount(coverage.searched, "photo")} ready to search
            {coverage.waiting > 0 ? ` · ${coverage.waiting.toLocaleString()} waiting` : ""}
            {coverage.unusable > 0
              ? ` · ${coverage.unusable.toLocaleString()} couldn't be prepared`
              : ""}
          </p>
          {activity.lastError ? (
            <p role="alert" className="mt-1 text-[11px] leading-4 text-destructive">
              {activity.lastError}
            </p>
          ) : null}
        </div>

        <div>
          <h4 className="text-xs">Searchable folders</h4>
          <ul className="mt-1 flex flex-col" aria-label="Searchable folders">
            {status.folders.map((folder) => {
              const info = coverage.folders.find((entry) => entry.path === folder.path);
              const unavailable = info?.state === "unavailable";
              return (
                <li key={folder.path} className="flex items-center gap-2 py-1">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs" title={folder.path}>
                      {folder.path}
                    </span>
                    <span className="block text-[11px] leading-4 text-muted-foreground">
                      {unavailable
                        ? "Unavailable: it may be on a drive that isn't connected"
                        : folder.paused
                          ? "Paused: searchable as it is, new photos wait"
                          : info?.lastCompleteCheckMs
                            ? `Last checked ${formatDateTime(info.lastCompleteCheckMs)}${info.lastCheckIncomplete ? ", the latest check didn't finish" : ""}`
                            : "Not checked yet"}
                    </span>
                  </span>
                  <Tip label={folder.paused ? "Resume this folder" : "Pause this folder"}>
                    <button
                      type="button"
                      aria-label={`${folder.paused ? "Resume" : "Pause"} ${folder.path}`}
                      className={rowIconButton}
                      onClick={() =>
                        void act(() => searchSetFolderPaused(folder.path, !folder.paused))
                      }
                    >
                      {folder.paused ? <Play /> : <Pause />}
                    </button>
                  </Tip>
                  <Tip label="Stop searching this folder">
                    <button
                      type="button"
                      aria-label={`Stop searching ${folder.path}`}
                      className={rowIconButton}
                      onClick={() => void act(() => searchRemoveFolder(folder.path))}
                    >
                      <Trash2 />
                    </button>
                  </Tip>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
            onClick={() =>
              void act(async () => {
                const path = await chooseFolder();
                if (path) await searchAddFolder(path);
              })
            }
          >
            <FolderPlus className="size-3.5" aria-hidden="true" />
            Add folder…
          </button>
          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
            Stopping a folder forgets what was prepared for it. Your photos are never changed.
          </p>
        </div>
      </div>
    </Section>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <div className="border-t border-border/60 p-4">
      <h3 className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground">
        Photo search
      </h3>
      {children}
    </div>
  );
}
