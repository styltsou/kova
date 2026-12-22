/** The four icons in `assets/icon/variants/`. `light` is the default. */
export type AppIconVariant = "light" | "dark" | "accent-light" | "accent-dark";

/**
 * Where the chosen icon shows on this installation: the launcher icon (Linux: Dock, app grid,
 * Alt+Tab, running or not), only the running window (Windows), or nowhere (a Linux install
 * without a `kova` launcher; macOS until its port).
 */
export type AppIconSupport = "launcher" | "window" | "none";

/** Mirrors `AppIconStatusDto` in `src-tauri/src/dto/app_icon.rs`. */
export interface AppIconStatus {
  icon: AppIconVariant;
  support: AppIconSupport;
}
