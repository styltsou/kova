import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/**
 * Thin wrappers over the native window. Kova draws its own title bar, so these are the only
 * places that talk to the window. Outside Tauri (tests, plain browser) every call is a no-op.
 */
export const inNativeShell = (): boolean => isTauri();

async function run(action: (window: ReturnType<typeof getCurrentWindow>) => Promise<unknown>) {
  if (!isTauri()) return;
  try {
    await action(getCurrentWindow());
  } catch (error) {
    console.warn("Window action failed:", error);
  }
}

export const minimizeWindow = () => run((window) => window.minimize());
export const toggleMaximizeWindow = () => run((window) => window.toggleMaximize());
export const closeWindow = () => run((window) => window.close());
export const startWindowDrag = () => run((window) => window.startDragging());

/** A 1×1 canvas that turns any CSS colour the page uses (`oklch(…)` included) into RGB. */
let colorProbe: CanvasRenderingContext2D | null | undefined;

function toRgba(color: string): [number, number, number, number] | null {
  colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!colorProbe) return null;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = color;
  colorProbe.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = colorProbe.getImageData(0, 0, 1, 1).data;
  return [red, green, blue, 255];
}

let windowBackground: string | null = null;

/**
 * Gives the native window and the webview the page's own background colour. While a resize is
 * being drawn, WebKitGTK shows them in the strip the page has not covered yet; left at their
 * defaults that strip is the toolkit's grey. Call after the theme changes.
 */
export function syncWindowBackground(): void {
  if (!isTauri() || typeof document === "undefined" || !document.body) return;
  const color = getComputedStyle(document.body).backgroundColor;
  if (color === windowBackground) return;
  const rgba = toRgba(color);
  if (!rgba) return;
  windowBackground = color;
  void getCurrentWebviewWindow()
    .setBackgroundColor(rgba)
    .catch((error: unknown) => console.warn("Could not set the window background:", error));
}
