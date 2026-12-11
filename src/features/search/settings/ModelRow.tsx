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
import { searchRemoveModel } from "@/lib/bindings";
import { cn } from "@/lib/utils";
import { cancelModelInstall, installSearchModel } from "@/features/search/install";
import { useSearchStore } from "@/features/search/search-store";
import { act } from "@/features/search/settings/actions";
import { MODEL_LOOK, modelStatus } from "@/features/search/settings/model-status";
import type { InstallProgress, SearchModel } from "@/types/search";

interface ModelRowProps {
  model: SearchModel;
  /** The running download, when it is this model's. */
  install: InstallProgress | null;
  /** The last download or loading error, when it is this model's. */
  error: string | null;
}

export function ModelRow({ model, install, error }: ModelRowProps) {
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
