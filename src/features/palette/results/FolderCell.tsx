import { Command as Cmdk } from "cmdk";
import { Pin } from "lucide-react";
import { FolderFace } from "@/components/shared/media/folder-face";
import { FOLDER_PATH } from "@/components/shared/media/folder-path";
import { useFolderSummary } from "@/features/folders/use-folder-summary";
import { useUIStore } from "@/stores/ui-store";

/** A folder card as the grid draws it, with the accent along its outline when highlighted. */
export function FolderCell({
  path,
  name,
  onSelect,
  onMenu,
}: {
  path: string;
  name: string;
  onSelect: () => void;
  /** Right-click: its own actions, as Alt+Enter opens them. */
  onMenu: () => void;
}) {
  const summary = useFolderSummary(path).data;
  const pinned = useUIStore((state) => state.pinnedFolders.includes(path));
  return (
    <Cmdk.Item
      value={`folder:${path}`}
      onSelect={onSelect}
      aria-label={`Folder ${name}`}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu();
      }}
      className="@container group relative block aspect-square cursor-pointer rounded-tile text-left outline-hidden"
    >
      <FolderFace name={name} summary={summary} tileSize={160} onPrintFailed={() => undefined} />
      <svg
        aria-hidden="true"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 z-30 hidden size-full overflow-visible fill-none stroke-kova-accent stroke-2 group-data-[selected=true]:block"
      >
        <path d={FOLDER_PATH} vectorEffect="non-scaling-stroke" />
      </svg>
      {pinned ? (
        <Pin
          aria-label="Pinned"
          className="absolute top-[16%] right-2 z-30 size-3.5 text-muted-foreground"
        />
      ) : null}
    </Cmdk.Item>
  );
}
