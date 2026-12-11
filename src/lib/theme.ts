import type { ThemeMode } from "@/types/gallery";
import { syncWindowBackground } from "@/lib/tauri/window";

const DARK_QUERY = "(prefers-color-scheme: dark)";

export function getSystemTheme(): "light" | "dark" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }

  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  return mode === "system" ? getSystemTheme() : mode;
}

export function applyTheme(mode: ThemeMode): void {
  if (typeof document === "undefined") return;

  const resolved = resolveTheme(mode);
  const root = document.documentElement;

  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = mode;
  root.style.colorScheme = resolved;
  syncWindowBackground();
}

export function subscribeToSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }

  const media = window.matchMedia(DARK_QUERY);
  const listener = () => onChange();

  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
