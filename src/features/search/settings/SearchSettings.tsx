import { Pause, Play, Plus, RefreshCw } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import {
  SettingsGroup,
  SettingsRow,
  settingsButton,
  settingsError,
  settingsHint,
  settingsIconButton,
} from "@/components/shared/settings/settings-ui";
import { chooseFolder } from "@/lib/tauri/dialog";
import { errorMessage, searchAddFolder, searchCheckNow, searchSetPaused } from "@/lib/bindings";
import { cn } from "@/lib/utils";
import { useSearchStore } from "@/features/search/search-store";
import { useInstallStore, useSearchStatus } from "@/features/search/use-search-status";
import { useUIStore } from "@/stores/ui-store";
import { act } from "@/features/search/settings/actions";
import { FolderRow } from "@/features/search/settings/FolderRow";
import { ModelRow } from "@/features/search/settings/ModelRow";

/** Settings → AI Search. */
export function SearchSettings() {
  const statusQuery = useSearchStatus();
  const status = statusQuery.data;
  const install = useInstallStore((state) => state.progress);
  const installError = useInstallStore((state) => state.error);
  const installErrorModel = useInstallStore((state) => state.errorModel);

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
              active={model}
              switching={activity.incomingModel !== null}
              activeHasIndex={model.state === "installed" && coverage.searched > 0}
              install={install?.model === entry.id ? install : null}
              anyInstall={install !== null}
              error={
                (installErrorModel === entry.id ? installError : null) ??
                (entry.role === "active" ? activity.runtimeError : null)
              }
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
