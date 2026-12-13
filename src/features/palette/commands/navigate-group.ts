import { ArrowLeft, ArrowRight, ArrowUp, FolderOpen } from "lucide-react";
import type { Command, CommandGroup } from "@/features/palette/commands/types";
import { parentPath } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";

export function navigateGroup(onOpenFolderDialog: () => void): CommandGroup {
  const ui = useUIStore.getState();
  const commands: Command[] = [];
  if (ui.historyIndex > 0) {
    commands.push({
      id: "back",
      label: "Back",
      icon: ArrowLeft,
      keys: "Alt ←",
      run: () => useUIStore.getState().goBack(),
    });
  }
  if (ui.historyIndex >= 0 && ui.historyIndex < ui.history.length - 1) {
    commands.push({
      id: "forward",
      label: "Forward",
      icon: ArrowRight,
      keys: "Alt →",
      run: () => useUIStore.getState().goForward(),
    });
  }
  if (ui.currentFolder && parentPath(ui.currentFolder)) {
    commands.push({
      id: "up",
      label: "Go to parent folder",
      icon: ArrowUp,
      keys: "Alt ↑",
      run: () => useUIStore.getState().goUp(),
    });
  }
  commands.push({
    id: "open-folder",
    label: "Open folder",
    opens: true,
    icon: FolderOpen,
    keys: "Ctrl O",
    run: onOpenFolderDialog,
  });
  return { heading: "Navigate", commands };
}
