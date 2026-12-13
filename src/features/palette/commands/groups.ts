import { folderGroup } from "@/features/palette/commands/folder-group";
import { navigateGroup } from "@/features/palette/commands/navigate-group";
import { photoGroup } from "@/features/palette/commands/photo-group";
import type { CommandContext, CommandGroup } from "@/features/palette/commands/types";
import { viewGroup } from "@/features/palette/commands/view-group";
import { useUIStore } from "@/stores/ui-store";

/** Everything that applies right now, grouped. */
export function commandGroups(context: CommandContext): CommandGroup[] {
  const { viewerPath, currentFolder } = useUIStore.getState();
  const inViewer = viewerPath !== null;
  return [
    photoGroup(context.items),
    !inViewer && currentFolder
      ? folderGroup(currentFolder, context.searchStatus, context.flatteningPaths)
      : null,
    !inViewer ? navigateGroup(context.onOpenFolderDialog) : null,
    viewGroup(inViewer),
  ].filter((group): group is CommandGroup => group !== null);
}
