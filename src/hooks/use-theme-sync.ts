import { useEffect } from "react";
import { applyTheme, subscribeToSystemTheme } from "@/lib/theme";
import { useUIStore } from "@/stores/ui-store";

export function useThemeSync(): void {
  const theme = useUIStore((state) => state.theme);

  useEffect(() => {
    applyTheme(theme);

    if (theme !== "system") return;

    return subscribeToSystemTheme(() => applyTheme("system"));
  }, [theme]);
}
