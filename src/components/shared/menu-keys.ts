import type { KeyboardEvent } from "react";

/**
 * Keys that run a menu item while its menu is open: the item is the one shown beside it ("C"),
 * pressed alone or with Ctrl, plus any others it answers to ("F2", "Delete"). Put the result on
 * the item as `data-menu-keys` and {@link runMenuKey} on the menu's content.
 */
export function menuKeys(shown: string, ...others: string[]): string {
  return [shown, ...others].join(" ").toLowerCase();
}

/**
 * Run the enabled item whose keys include the one pressed, by clicking it, so the menu closes (or
 * stays open) exactly as it does for a pointer. Other keys keep the menu's own behaviour.
 */
export function runMenuKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey) return;
  const key = event.key.toLowerCase();
  for (const item of event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-keys]")) {
    if (item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")) {
      continue;
    }
    if (item.dataset.menuKeys?.split(" ").includes(key)) {
      event.preventDefault();
      event.stopPropagation();
      item.click();
      return;
    }
  }
}
