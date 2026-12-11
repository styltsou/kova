import { defaultFilter } from "cmdk";
import { SORT_OPTIONS } from "@/lib/sort";
import { useUIStore } from "@/stores/ui-store";
import { PICKER_TITLE, THEME_OPTIONS } from "@/features/palette/constants";
import type { Picker, PickerRow } from "@/features/palette/types";

export function pickerTitle(picker: Picker) {
  return picker.kind === "item" ? picker.title : PICKER_TITLE[picker.kind];
}

/** The enabled row whose label best matches; the first of equals wins, and blank text matches none. */
export function bestMatch(rows: PickerRow[], text: string): string | undefined {
  const search = text.trim();
  if (!search) return undefined;
  let best: { value: string; score: number } | undefined;
  for (const row of rows) {
    if (row.disabled) continue;
    const score = defaultFilter(row.label, search);
    if (score > 0 && (!best || score > best.score)) best = { value: row.value, score };
  }
  return best?.value;
}

export function pickerEntries(picker: Picker): PickerRow[] {
  const ui = useUIStore.getState();
  const allPhotos = ui.viewMode === "allPhotos";
  const entries: PickerRow[] =
    picker.kind === "item"
      ? picker.actions.map((action) => ({
          value: `item:${action.id}`,
          label: action.label,
          icon: action.icon,
          destructive: action.destructive,
          divided: action.divided,
          disabled: action.disabled,
          opens: action.opens,
          step: action.step,
          run: action.run,
        }))
      : picker.kind === "theme"
        ? THEME_OPTIONS.map((option) => ({
            value: `theme:${option.value}`,
            label: option.label,
            icon: option.icon,
            current: ui.theme === option.value,
            run: () => useUIStore.getState().setTheme(option.value),
          }))
        : [
            ...SORT_OPTIONS.map((option) => ({
              value: `sort:${option.value}`,
              label: option.label,
              current: (allPhotos ? ui.treeSortKey : ui.sortKey) === option.value,
              run: () => {
                const store = useUIStore.getState();
                if (allPhotos) store.setTreeSortKey(option.value);
                else store.setSortKey(option.value);
              },
            })),
            {
              value: "sort:direction",
              label: "Reverse the order",
              divided: true,
              run: () => {
                const store = useUIStore.getState();
                if (allPhotos) store.toggleTreeSortDirection();
                else store.toggleSortDirection();
              },
            },
          ];
  return entries;
}
