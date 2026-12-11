import { useEffect, useMemo, useState } from "react";
import { FolderPlus, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { chooseFolder } from "@/lib/tauri/dialog";
import { errorMessage, searchAddFolder, searchSetPaused, searchUseModel } from "@/lib/bindings";
import { formatBytes, isPathInside, parentPath } from "@/lib/format";
import { cn } from "@/lib/utils";
import { installSearchModel } from "@/features/search/install";
import { useSearchStore } from "@/features/search/search-store";
import {
  refreshSearchStatus,
  useInstallStore,
  useSearchStatus,
} from "@/features/search/use-search-status";
import { useSpecialDirs } from "@/features/folders/use-folder-listing";
import { useUIStore } from "@/stores/ui-store";

interface Candidate {
  path: string;
  checked: boolean;
  /** Where it came from, for the row's note. */
  origin: "pictures" | "open" | "added";
}

/** The folders setup offers (local-retrieval.md §4): Pictures, and the open folder unless it is
 * the home folder, a filesystem root, or already inside Pictures. */
export function setupCandidates(
  pictures: string | null,
  home: string | null,
  open: string | null,
  listed: string[],
): Candidate[] {
  const covered = (path: string) => listed.some((folder) => isPathInside(path, folder));
  const candidates: Candidate[] = [];
  if (pictures && !covered(pictures)) {
    candidates.push({ path: pictures, checked: true, origin: "pictures" });
  }
  if (open && !covered(open) && !(pictures && isPathInside(open, pictures))) {
    const broad = open === home || parentPath(open) === null;
    candidates.push({ path: open, checked: !broad, origin: "open" });
  }
  return candidates;
}

/**
 * First use of search: what it does, the model download, and the folders to make searchable.
 * Nothing is read until the user confirms. Dismissing it leaves browsing as it was.
 */
export function SetupDialog() {
  const open = useSearchStore((state) => state.setupOpen);
  const setOpen = useSearchStore((state) => state.setSetupOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {open ? <SetupContent onDone={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

function SetupContent({ onDone }: { onDone: () => void }) {
  const statusQuery = useSearchStatus();
  const status = statusQuery.data;
  const dirs = useSpecialDirs().data;
  const currentFolder = useUIStore((state) => state.currentFolder);
  const installing = useInstallStore((state) => state.progress !== null);
  const installError = useInstallStore((state) => state.error);
  const listed = useMemo(() => status?.folders.map((folder) => folder.path) ?? [], [status]);

  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  /** The model the user picked; the one in use (the default) until they pick. */
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Offer the folders once status and places are known; later changes keep the user's ticks.
  useEffect(() => {
    if (candidates !== null || !status || !dirs) return;
    setCandidates(setupCandidates(dirs.pictures, dirs.home, currentFolder, listed));
  }, [candidates, status, dirs, currentFolder, listed]);

  // Nothing is installed yet, so choosing another model replaces the default at once.
  const offerChoice =
    status !== undefined &&
    status.models.length > 1 &&
    status.models.every((entry) => entry.state !== "installed") &&
    status.activity.incomingModel === null &&
    !installing;
  const model =
    (offerChoice && picked ? status?.models.find((entry) => entry.id === picked) : undefined) ??
    status?.model;
  const needsModel = model !== undefined && model.state !== "installed";
  const remaining = model ? Math.max(0, model.sizeBytes - model.downloadedBytes) : 0;
  const chosen = (candidates ?? []).filter((candidate) => candidate.checked);
  const canConfirm = !busy && status !== undefined && (chosen.length > 0 || listed.length > 0);

  const addAnother = async () => {
    try {
      const path = await chooseFolder();
      if (!path) return;
      setCandidates((current) => {
        const list = current ?? [];
        if (list.some((candidate) => candidate.path === path) || listed.includes(path)) return list;
        return [...list, { path, checked: true, origin: "added" }];
      });
    } catch {
      // A dismissed or unavailable dialog changes nothing.
    }
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      // Setting up asks for photos to be prepared: a pause left from earlier ends here.
      await searchSetPaused(false);
      if (model && status && model.id !== status.model.id) {
        await searchUseModel(model.id);
      }
      for (const candidate of chosen) {
        await searchAddFolder(candidate.path);
      }
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
      refreshSearchStatus();
      return;
    }
    refreshSearchStatus();
    setBusy(false);
    onDone();
    if (needsModel && !installing && model) {
      void installSearchModel({ ...model, role: "active" });
    } else if (!needsModel && currentFolder) {
      useSearchStore.getState().enter(currentFolder);
    }
  };

  return (
    <DialogContent className="w-[min(92vw,30rem)]" closeLabel="Close">
      <header className="pt-3 pr-12 pl-4">
        <DialogTitle>Set up AI Search</DialogTitle>
        <DialogDescription className="mt-1 text-xs leading-5">
          Find photos by describing them, like “snowy mountains by a lake”. Search runs on this
          computer: your photos and searches are never uploaded.
        </DialogDescription>
      </header>

      {statusQuery.isError ? (
        <p role="alert" className="px-4 pt-3 text-xs text-destructive">
          {errorMessage(statusQuery.error)}
        </p>
      ) : null}

      {needsModel && model ? (
        <section className="mx-4 mt-4 rounded-md border border-border/70 p-3">
          <h3 className="text-xs font-medium">Search model</h3>
          {offerChoice && status ? (
            <div role="radiogroup" aria-label="Search model" className="mt-1.5 flex flex-col gap-1">
              {status.models.map((entry) => (
                <label
                  key={entry.id}
                  className="flex cursor-pointer items-start gap-2 py-1 text-xs"
                >
                  <input
                    type="radio"
                    name="search-model"
                    checked={entry.id === model.id}
                    onChange={() => setPicked(entry.id)}
                    className="mt-0.5 accent-kova-accent"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="font-medium">{entry.name}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {formatBytes(Math.max(0, entry.sizeBytes - entry.downloadedBytes))}
                      </span>
                    </span>
                    <span className="block text-[11px] leading-4 text-muted-foreground">
                      {entry.summary}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          ) : null}
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {offerChoice ? "" : `${model.name}. `}A one-time download of {formatBytes(remaining)}
            {model.state === "partial" ? " (the rest of an earlier download)" : ""}. After that,
            search works offline.
          </p>
          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
            {model.attribution} · {model.license}
          </p>
          {installing ? (
            <p className="mt-2 flex items-center gap-1.5 text-xs" role="status">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Downloading…
            </p>
          ) : null}
          {installError ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              The last download failed: {installError}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="px-4 pt-4">
        <h3 className="text-xs font-medium">Folders to search</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Subfolders are included. Only the folders you choose are read.
        </p>
        <ul className="mt-2 flex flex-col gap-1">
          {listed.map((path) => (
            <li key={path} className="flex items-start gap-2 py-1 text-xs">
              <input
                type="checkbox"
                checked
                disabled
                aria-label={`${path} (already searchable)`}
                className="mt-0.5 accent-kova-accent"
              />
              <span className="min-w-0">
                <span className="block break-all">{path}</span>
                <span className="text-[11px] text-muted-foreground">Already searchable</span>
              </span>
            </li>
          ))}
          {(candidates ?? []).map((candidate) => (
            <li key={candidate.path}>
              <label className="flex cursor-pointer items-start gap-2 py-1 text-xs">
                <input
                  type="checkbox"
                  checked={candidate.checked}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setCandidates((current) =>
                      (current ?? []).map((entry) =>
                        entry.path === candidate.path ? { ...entry, checked } : entry,
                      ),
                    );
                  }}
                  className="mt-0.5 accent-kova-accent"
                />
                <span className="min-w-0">
                  <span className="block break-all">{candidate.path}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {candidate.origin === "pictures"
                      ? "Your Pictures folder"
                      : candidate.origin === "open"
                        ? "The folder you have open"
                        : "Added by you"}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => void addAnother()}
          className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
        >
          <FolderPlus className="size-3.5" aria-hidden="true" />
          Add another folder…
        </button>
      </section>

      {error ? (
        <p role="alert" className="px-4 pt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <footer className="mt-4 flex justify-end gap-2 border-t border-border/60 p-3">
        <button
          type="button"
          onClick={onDone}
          className="inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium transition-colors hover:bg-foreground/[0.07]"
        >
          Not now
        </button>
        <button
          type="button"
          disabled={!canConfirm}
          onClick={() => void confirm()}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/85",
            "disabled:pointer-events-none disabled:opacity-50",
          )}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {needsModel && !installing
            ? `Download ${model ? formatBytes(remaining) : ""} and set up`
            : "Set up AI Search"}
        </button>
      </footer>
    </DialogContent>
  );
}
