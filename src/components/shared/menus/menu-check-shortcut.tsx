import { Check } from "lucide-react";
import { Shortcut } from "@/components/ui/kbd";

/**
 * A menu checkbox's check drawn just before its shortcut, so the item keeps its icon at the start
 * and its shortcut at the same right edge as every other item's. Use with `indicator="none"`.
 */
export function MenuCheckShortcut({ checked, keys }: { checked: boolean; keys: string }) {
  return (
    <span className="ml-auto flex items-center gap-2 pl-4">
      <Check aria-hidden="true" className={checked ? "size-4" : "invisible size-4"} />
      <Shortcut keys={keys} variant="plain" />
    </span>
  );
}
