import { FolderMinus } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import { settingsDangerIconButton, settingsHint } from "@/components/shared/settings/settings-ui";
import { searchRemoveFolder } from "@/lib/bindings";
import { basename } from "@/lib/format";
import { cn } from "@/lib/utils";
import { act } from "@/features/search/settings/actions";
import { folderStatus, STATUS_LOOK } from "@/features/search/settings/folder-status";
import type { FolderCoverage, SearchFolder } from "@/types/search";

interface FolderRowProps {
  folder: SearchFolder;
  info: FolderCoverage | undefined;
  /** A preparation pass is running. */
  working: boolean;
  /** All preparation is paused. */
  paused: boolean;
}

export function FolderRow({ folder, info, working, paused }: FolderRowProps) {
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
