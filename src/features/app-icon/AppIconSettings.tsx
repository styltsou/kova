import { useRef, type KeyboardEvent } from "react";
import { SettingsRow, settingsError } from "@/components/shared/settings/settings-ui";
import { cn } from "@/lib/utils";
import type { AppIconSupport, AppIconVariant } from "@/types/app-icon";
import { APP_ICON_IMAGES, useAppIcon } from "./use-app-icon";

const TILES: readonly { variant: AppIconVariant; label: string }[] = [
  { variant: "light", label: "Black on white" },
  { variant: "dark", label: "White on black" },
  { variant: "accent-light", label: "Violet on white" },
  { variant: "accent-dark", label: "Violet on black" },
];

const WHERE: Record<AppIconSupport, string> = {
  launcher: "Changes Kova's icon in the Dock and the app grid.",
  window:
    "Changes the taskbar icon while Kova is open. Pinned and Start menu shortcuts keep the default icon.",
  none: "This installation of Kova can't change its icon.",
};

/** Settings → General → App icon: four tiles (docs/proposals/app-icon-picker.md §2). */
export function AppIconSettings() {
  const { status, error, choose } = useAppIcon();
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);

  const selected = status?.icon ?? "light";
  const disabled = !status || status.support === "none";

  const pick = (variant: AppIconVariant) => {
    if (variant !== selected) void choose(variant);
  };

  // A radio group: arrows move and pick, Home and End jump to the ends.
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = TILES.length - 1;
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    tiles.current[next]?.focus();
    pick(TILES[next].variant);
  };

  return (
    <SettingsRow
      label={<span id="setting-app-icon-label">App icon</span>}
      description={
        <>
          {status ? WHERE[status.support] : null}
          {error ? <span className={cn(settingsError, "block")}>{error}</span> : null}
        </>
      }
    >
      <div
        role="radiogroup"
        aria-labelledby="setting-app-icon-label"
        aria-disabled={disabled || undefined}
        className="flex shrink-0 gap-2.5"
      >
        {TILES.map(({ variant, label }, index) => {
          const checked = variant === selected;
          return (
            <button
              key={variant}
              ref={(element) => {
                tiles.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={label}
              title={label}
              disabled={disabled}
              tabIndex={checked ? 0 : -1}
              onClick={() => pick(variant)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={cn(
                "size-11 shrink-0 rounded-[10px] outline-none transition-shadow",
                "ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring/60",
                "disabled:pointer-events-none disabled:opacity-50",
                checked && "ring-2 ring-primary focus-visible:ring-primary",
              )}
            >
              <img src={APP_ICON_IMAGES[variant]} alt="" draggable={false} className="size-full" />
            </button>
          );
        })}
      </div>
    </SettingsRow>
  );
}
