/** Keep webview zoom from changing the size of the application chrome. */
export function preventPageZoom() {
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) event.preventDefault();
  };
  const keydown = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && ["+", "=", "-", "0"].includes(event.key)) {
      event.preventDefault();
    }
  };
  const gesture = (event: Event) => event.preventDefault();

  window.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("keydown", keydown);
  window.addEventListener("gesturestart", gesture, { passive: false });
  window.addEventListener("gesturechange", gesture, { passive: false });
  return () => {
    window.removeEventListener("wheel", wheel);
    window.removeEventListener("keydown", keydown);
    window.removeEventListener("gesturestart", gesture);
    window.removeEventListener("gesturechange", gesture);
  };
}
