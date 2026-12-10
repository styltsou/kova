import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The outlined button used across Settings. */
export const settingsButton = cn(
  "inline-flex h-9 shrink-0 items-center gap-2 rounded-md border border-border px-3.5 text-sm font-medium transition-colors hover:bg-foreground/[0.06]",
  "disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
);

/** `settingsButton` for an action that removes or signs out. */
export const settingsDangerButton = cn(
  settingsButton,
  "border-destructive/40 text-destructive hover:bg-destructive/10",
);

/** A square icon button that removes something from a list. */
export const settingsDangerIconButton =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive [&_svg]:size-[18px]";

/** Secondary text under a label. */
export const settingsHint = "text-[13px] leading-5 text-muted-foreground";

/** Error text under a label. */
export const settingsError = "text-[13px] leading-5 text-destructive";

interface SettingsGroupProps {
  title?: string;
  /** Shown on the right of the title, e.g. an Add button. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** A note under the card. */
  footer?: ReactNode;
}

/** A titled card; its direct rows are separated by hairlines. */
export function SettingsGroup({ title, action, children, className, footer }: SettingsGroupProps) {
  return (
    <section className={cn("flex flex-col gap-2.5", className)}>
      {title || action ? (
        <div className="flex min-h-9 items-center justify-between gap-3 px-1">
          {title ? <h3 className="text-sm font-semibold">{title}</h3> : <span />}
          {action}
        </div>
      ) : null}
      <div className="divide-y divide-border/70 rounded-lg border border-border/80 bg-foreground/[0.015]">
        {children}
      </div>
      {footer ? <p className={cn(settingsHint, "px-1")}>{footer}</p> : null}
    </section>
  );
}

interface SettingsRowProps {
  label: ReactNode;
  /** Ties the label to its control. */
  htmlFor?: string;
  description?: ReactNode;
  children?: ReactNode;
}

/** A label (and optional description) on the left, its control on the right. */
export function SettingsRow({ label, htmlFor, description, children }: SettingsRowProps) {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-4">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-sm leading-6">
            {label}
          </label>
        ) : (
          <div className="text-sm leading-6">{label}</div>
        )}
        {description ? <p className={cn(settingsHint, "mt-0.5")}>{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** A block inside a group that is not a label/control row (a list, a note). */
export function SettingsBlock({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("px-5 py-4", className)}>{children}</div>;
}
