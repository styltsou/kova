import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import {
  settingsButton,
  settingsDangerButton,
  settingsDangerIconButton,
  settingsError,
  settingsHint,
} from "@/components/shared/settings/settings-ui";
import { searchCancelSwitch, searchRemoveModel, searchUseModel } from "@/lib/bindings";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { cancelModelInstall, installSearchModel } from "@/features/search/install";
import { useSearchStore } from "@/features/search/search-store";
import { useToastStore } from "@/features/trash/toast-store";
import { act } from "@/features/search/settings/actions";
import { MODEL_LOOK, modelStatus } from "@/features/search/settings/model-status";
import type { InstallProgress, SearchModel } from "@/types/search";

interface ModelRowProps {
  model: SearchModel;
  /** The model searches use now. */
  active: SearchModel;
  /** A model is being prepared to replace the active one. */
  switching: boolean;
  /** The active model has an index that keeps answering during a switch. */
  activeHasIndex: boolean;
  /** The running download, when it is this model's. */
  install: InstallProgress | null;
  /** Some model is downloading (this one or another). */
  anyInstall: boolean;
  /** The last download or loading error, when it is this model's. */
  error: string | null;
}

type Confirm = "remove" | "use" | "cancelSwitch" | null;

/** What Use will do, said once in the row before it happens (model-switching-plan.md §1). */
export function switchConfirmText(
  model: SearchModel,
  active: SearchModel,
  activeHasIndex: boolean,
): string {
  const download = model.state === "installed" ? null : formatBytes(model.sizeBytes);
  if (activeHasIndex) {
    const lead = download
      ? `Downloads ${download} and indexes your photos again`
      : "Indexes your photos again";
    return `${lead}, which can take hours. ${active.name} keeps answering searches until it's done, then it's removed.`;
  }
  const lead = download ? `Downloads ${download} and uses` : "Uses";
  return `${lead} it for AI Search instead of ${active.name}.`;
}

async function switchTo(model: SearchModel): Promise<void> {
  const outcome = await searchUseModel(model.id);
  if (outcome === "unchanged") return;
  useSearchStore.getState().markOutdated();
  if (model.state !== "installed") {
    void installSearchModel({ ...model, role: outcome === "switching" ? "incoming" : "active" });
  } else if (outcome === "switched") {
    useToastStore.getState().show({ kind: "info", message: `AI Search now uses ${model.name}.` });
  }
}

export function ModelRow({
  model,
  active,
  switching,
  activeHasIndex,
  install,
  anyInstall,
  error,
}: ModelRowProps) {
  const [confirm, setConfirm] = useState<Confirm>(null);
  const status = modelStatus(model, install);
  const look = MODEL_LOOK[status.kind];
  // A confirm that no longer applies (the row's state moved on) is not shown.
  const shown: Confirm =
    confirm === "remove" && model.role === "active" && model.state === "installed" && !install
      ? "remove"
      : confirm === "use" && model.role === "none" && !switching && !anyInstall
        ? "use"
        : confirm === "cancelSwitch" && model.role === "incoming"
          ? "cancelSwitch"
          : null;

  const confirmButtons = (label: string, run: () => void) => (
    <span className="-my-1.5 flex items-center gap-2">
      <button
        type="button"
        className={label === "Switch" ? settingsButton : settingsDangerButton}
        onClick={() => {
          setConfirm(null);
          run();
        }}
      >
        {label}
      </button>
      <button type="button" className={settingsButton} onClick={() => setConfirm(null)}>
        Keep
      </button>
    </span>
  );

  const trash = (label: string, ariaLabel: string, next: Confirm) => (
    <Tip label={label}>
      <button
        type="button"
        aria-label={ariaLabel}
        className={cn(settingsDangerIconButton, "-my-1.5 -mr-2")}
        onClick={() => setConfirm(next)}
      >
        <Trash2 />
      </button>
    </Tip>
  );

  const download = (
    <button
      type="button"
      className={cn(settingsButton, "-my-1.5")}
      onClick={() => void installSearchModel(model)}
    >
      {model.state === "partial" ? "Resume download" : "Download"}
    </button>
  );

  let action: ReactNode = null;
  let note: string | null = null;
  if (shown === "remove") {
    note = "Deletes the model and its index. Your photos and folder choices are kept.";
    action = confirmButtons("Remove", () => {
      useSearchStore.getState().leave(false);
      void act(() => searchRemoveModel(model.id));
    });
  } else if (shown === "use") {
    note = switchConfirmText(model, active, activeHasIndex);
    action = confirmButtons("Switch", () => void act(() => switchTo(model)));
  } else if (shown === "cancelSwitch") {
    note = `Deletes ${model.name} and what it has indexed. ${active.name} stays in use.`;
    action = confirmButtons("Cancel switch", () => void act(searchCancelSwitch));
  } else if (model.role === "incoming") {
    action = (
      <span className="-my-1.5 flex items-center gap-2">
        {model.state !== "installed" && !install ? download : null}
        {trash("Cancel switch", `Cancel switch to ${model.name}`, "cancelSwitch")}
      </span>
    );
  } else if (model.role === "active" && install) {
    action = (
      <button type="button" className={cn(settingsButton, "-my-1.5")} onClick={cancelModelInstall}>
        Cancel
      </button>
    );
  } else if (model.role === "active" && model.state !== "installed") {
    action = anyInstall ? null : download;
  } else if (model.role === "active") {
    // The model in use is kept while another is prepared to replace it.
    action = switching ? null : trash("Remove model", `Remove ${model.name}`, "remove");
  } else if (!switching && !anyInstall) {
    action = (
      <button
        type="button"
        className={cn(settingsButton, "-my-1.5")}
        onClick={() => setConfirm("use")}
      >
        Use
      </button>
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
      {status.progress !== null && !note ? (
        <Progress
          aria-label={
            status.kind === "indexing" ? `${model.name} indexing` : `${model.name} download`
          }
          className="mt-2.5"
          value={status.progress}
        />
      ) : null}
      <div
        className={cn(
          settingsHint,
          status.progress !== null && !note ? "mt-1.5" : "mt-0.5",
          "flex items-baseline justify-between gap-4",
        )}
      >
        <span className="min-w-0" role={model.role !== "none" ? "status" : undefined}>
          {note ?? status.detail}
        </span>
        {status.size && !note ? <span className="shrink-0">{status.size}</span> : null}
      </div>
      {error ? (
        <p role="alert" className={cn(settingsError, "mt-1")}>
          {error}
        </p>
      ) : null}
    </li>
  );
}
