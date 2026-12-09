import { Fragment, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { menuLabel, photoActions } from "@/features/grid/item-actions";
import { Shortcut } from "@/components/ui/kbd";
import { menuKeys, runMenuKey } from "@/components/shared/menu-keys";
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
        onKeyDown={runMenuKey}
        className={`${GLASS} w-max min-w-48 whitespace-nowrap p-1.5 duration-150 ease-out motion-reduce:animate-none`}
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
              data-menu-keys={
                action.keys ? menuKeys(action.keys, ...(action.alsoKeys ?? [])) : undefined
              }
            >
              <action.icon />
              {menuLabel(action)}
              {action.keys ? (
                <Shortcut keys={action.keys} className="ml-auto pl-4" variant="plain" />
              ) : null}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
