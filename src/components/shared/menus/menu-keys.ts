import type { KeyboardEvent } from "react";

/**
 * Menus show each item's real shortcut ("Ctrl C", "F2", "Del"), the one that works anywhere in
 * the app, and that exact shortcut also runs the item while its menu is open. A key pressed
 * without its Ctrl is left to the menu's own type-to-jump (decided 2026-12-10).
 *
 * Put `menuKeys(shown)` on the item as `data-menu-keys` and {@link runMenuKey} on the menu's
 * content.
 */
export function menuKeys(...shortcuts: string[]): string {
  return shortcuts.map((shortcut) => normalize(shortcut.split(" "))).join("|");
}

/** Names as menus write them, to what `KeyboardEvent.key` says. */
const KEY_NAMES: Record<string, string> = { del: "delete", "−": "-", "=": "+" };

/**
 * A shortcut as lowercase parts in a fixed order, so the written one and the pressed one compare.
 * Shift is left out for punctuation: it is part of how "+" is typed, and the character already
 * says which key it was.
 */
function normalize(parts: string[]): string {
  const lower = parts.map((part) => part.toLowerCase());
  const raw = lower[lower.length - 1] ?? "";
  const key = KEY_NAMES[raw] ?? raw;
  const punctuation = key.length === 1 && !/[a-z0-9]/.test(key);
  const modifiers = ["ctrl", "alt", "shift"].filter(
    (modifier) => lower.includes(modifier) && !(modifier === "shift" && punctuation),
  );
  return [...modifiers, key].join(" ");
}

function pressed(event: KeyboardEvent<HTMLElement>): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  parts.push(event.key);
  return normalize(parts);
}

/**
 * Run the enabled item whose shortcut was pressed, by clicking it, so the menu closes (or stays
 * open) exactly as it does for a pointer. Other keys keep the menu's own behaviour.
 */
export function runMenuKey(event: KeyboardEvent<HTMLElement>): void {
  const shortcut = pressed(event);
  for (const item of event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-keys]")) {
    if (item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")) {
      continue;
    }
    if (item.dataset.menuKeys?.split("|").includes(shortcut)) {
      event.preventDefault();
      event.stopPropagation();
      item.click();
      return;
    }
  }
}
