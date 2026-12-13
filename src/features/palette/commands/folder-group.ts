import { FolderPlus, Pin, PinOff, Search, SquarePen, Trash2 } from "lucide-react";
import type { Command, CommandGroup } from "@/features/palette/commands/types";
import { openSearch } from "@/features/search/open-search";
import { useSearchStore } from "@/features/search/search-store";
import { refreshSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, isPathInside, parentPath, toastName } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { SearchStatus } from "@/types/search";

async function addToSearch(folder: string) {
  try {
    await searchAddFolder(folder);
    refreshSearchStatus();
    useToastStore.getState().show({
      kind: "info",
      message: `Preparing ${toastName(basename(folder))} for search. Results appear as photos are ready.`,
    });
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  }
}

export function folderGroup(
  folder: string,
  status: SearchStatus | undefined,
  flatteningPaths: readonly string[],
): CommandGroup {
  const ui = useUIStore.getState();
  const pinned = ui.pinnedFolders.includes(folder);
  const covered = status?.folders.some((entry) => isPathInside(folder, entry.path)) ?? true;
  const commands: Command[] = [
    {
      id: "search-folder",
      takesFocus: true,
      label: "Search in folder",
      icon: Search,
      keys: "Ctrl F",
      run: () => {
        if (useSearchStore.getState().active) {
          useSearchStore.getState().enter(folder);
        } else void openSearch();
      },
    },
    {
      id: "new-folder",
      label: "New folder",
      icon: FolderPlus,
      step: { kind: "folder", request: { kind: "create", path: folder, name: basename(folder) } },
    },
    {
      id: "rename-folder",
      label: "Rename folder",
      icon: SquarePen,
      step: { kind: "folder", request: { kind: "rename", path: folder, name: basename(folder) } },
    },
    {
      id: "pin",
      label: pinned ? "Unpin folder" : "Pin folder",
      icon: pinned ? PinOff : Pin,
      run: () => useUIStore.getState().togglePinned(folder),
    },
  ];
  if (status && !covered) {
    commands.push({
      id: "add-to-search",
      label: "Add this folder to AI Search",
      icon: Search,
      run: () => void addToSearch(folder),
    });
  }
  if (
    parentPath(folder) &&
    !flatteningPaths.some((path) => isPathInside(path, folder) || isPathInside(folder, path))
  ) {
    commands.push({
      id: "trash-current-folder",
      label: "Move to Trash",
      keywords: ["delete folder", "remove folder"],
      icon: Trash2,
      destructive: true,
      step: { kind: "folder", request: { kind: "trash", path: folder, name: basename(folder) } },
    });
  }
  return { heading: "This folder", subject: basename(folder), commands };
}
