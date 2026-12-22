import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { appIconStatus, errorMessage, setAppIcon } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import type { AppIconStatus, AppIconVariant } from "@/types/app-icon";
import lightIcon from "../../../assets/icon/variants/light/128.png";
import darkIcon from "../../../assets/icon/variants/dark/128.png";
import accentLightIcon from "../../../assets/icon/variants/accent-light/128.png";
import accentDarkIcon from "../../../assets/icon/variants/accent-dark/128.png";

export const APP_ICON_KEY = ["app-icon"] as const;

/** 128 px previews of the four icons, bundled with the frontend (no bytes over IPC). */
export const APP_ICON_IMAGES: Record<AppIconVariant, string> = {
  light: lightIcon,
  dark: darkIcon,
  "accent-light": accentLightIcon,
  "accent-dark": accentDarkIcon,
};

/**
 * The app icon setting (docs/proposals/app-icon-picker.md). Outside Kova's window, or if Rust
 * cannot be asked, `status` stays undefined and callers show the default icon.
 */
export function useAppIcon() {
  const query = useQuery<AppIconStatus>({
    queryKey: APP_ICON_KEY,
    queryFn: appIconStatus,
    staleTime: Infinity,
    retry: false,
  });
  const [error, setError] = useState<string | null>(null);
  const choose = async (icon: AppIconVariant) => {
    const previous = queryClient.getQueryData<AppIconStatus>(APP_ICON_KEY);
    // Show the choice at once; Rust's answer replaces it.
    if (previous) queryClient.setQueryData<AppIconStatus>(APP_ICON_KEY, { ...previous, icon });
    setError(null);
    try {
      queryClient.setQueryData(APP_ICON_KEY, await setAppIcon(icon));
    } catch (failure) {
      setError(errorMessage(failure));
      void queryClient.invalidateQueries({ queryKey: APP_ICON_KEY });
    }
  };

  return { status: query.data, error, choose };
}
