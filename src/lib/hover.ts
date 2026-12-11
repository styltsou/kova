import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@/lib/tauri/tauri";

const RESET_EVENT = "kova:hover-reset";
const POINTER_LEFT_EVENT = "kova:window-pointer-left";

/** CSS hover and pointer-owned UI share this gate; selection and focus never use it. */
export function hoverAllowed(): boolean {
  return !document.documentElement.hasAttribute("data-hover-suspended");
}

export function onHoverReset(reset: () => void): () => void {
  window.addEventListener(RESET_EVENT, reset);
  return () => window.removeEventListener(RESET_EVENT, reset);
}

/** Install once for the whole document, including portalled menus and tooltips. */
export function installHoverLifecycle(): () => void {
  let disposed = false;
  let focused = document.hasFocus();
  let unlisten: (() => void) | undefined;
  const root = document.documentElement;
  const suspend = () => {
    if (!hoverAllowed()) return;
    root.setAttribute("data-hover-suspended", "");
    window.dispatchEvent(new Event(RESET_EVENT));
  };
  const blur = () => {
    focused = false;
    suspend();
  };
  // Focus alone must not bring back stale hover. Wait for fresh pointer input in the window.
  const focus = () => {
    focused = true;
  };
  const resume = (event: PointerEvent) => {
    // Captured drags can keep delivering moves after the pointer has left the viewport.
    const outside =
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX >= window.innerWidth ||
      event.clientY >= window.innerHeight;
    if (event.pointerType === "touch" || outside) {
      suspend();
    } else if (focused && !document.hidden && !hoverAllowed()) {
      root.removeAttribute("data-hover-suspended");
    }
  };
  const visibility = () => {
    if (document.hidden) suspend();
  };

  window.addEventListener("blur", blur);
  window.addEventListener("focus", focus);
  window.addEventListener("pointermove", resume, true);
  window.addEventListener("pointerdown", resume, true);
  // These do not bubble: only leaving the document counts, never moving between controls.
  root.addEventListener("pointerleave", suspend);
  root.addEventListener("mouseleave", suspend);
  window.addEventListener("pointercancel", suspend);
  window.addEventListener(POINTER_LEFT_EVENT, suspend);
  document.addEventListener("visibilitychange", visibility);
  if (!focused) suspend();
  visibility();

  if (isTauri()) {
    void getCurrentWindow()
      .onFocusChanged(({ payload }) => {
        if (disposed) return;
        if (payload) focus();
        else blur();
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => console.warn("Could not watch hover window focus:", error));
  }

  return () => {
    disposed = true;
    unlisten?.();
    window.removeEventListener("blur", blur);
    window.removeEventListener("focus", focus);
    window.removeEventListener("pointermove", resume, true);
    window.removeEventListener("pointerdown", resume, true);
    root.removeEventListener("pointerleave", suspend);
    root.removeEventListener("mouseleave", suspend);
    window.removeEventListener("pointercancel", suspend);
    window.removeEventListener(POINTER_LEFT_EVENT, suspend);
    document.removeEventListener("visibilitychange", visibility);
    root.removeAttribute("data-hover-suspended");
  };
}
