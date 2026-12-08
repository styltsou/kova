import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Text field with Kova's accent border, including pointer and keyboard focus. */
export function TextInput({ className, ...props }: ComponentProps<typeof Input>) {
  return (
    <Input
      className={cn(
        "focus:border-kova-accent focus-visible:border-kova-accent focus-visible:ring-0 aria-invalid:ring-0 aria-invalid:focus:border-destructive aria-invalid:focus-visible:border-destructive dark:aria-invalid:ring-0 dark:aria-invalid:focus-visible:border-destructive",
        className,
      )}
      {...props}
    />
  );
}
