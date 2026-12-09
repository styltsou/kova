import { Fragment, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { menuLabel, photoActions } from "@/features/grid/item-actions";
import { GLASS } from "@/lib/glass";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry } from "@/types/gallery";

export function ImageContextMenu({ entry, children }: { entry: FileEntry; children: ReactNode }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={() => useUIStore.getState().setFocusedPath(entry.path)}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className={`${GLASS} w-48 p-1.5 duration-150 ease-out motion-reduce:animate-none`}
      >
        {photoActions(entry).map((action) => (
          <Fragment key={action.id}>
            {action.divided ? <ContextMenuSeparator /> : null}
            <ContextMenuItem
              variant={action.destructive ? "destructive" : "default"}
              disabled={action.disabled}
              className={
                action.destructive
                  ? "cursor-pointer rounded-sm"
                  : "cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground"
              }
              onSelect={action.run}
            >
              <action.icon />
              {menuLabel(action)}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
