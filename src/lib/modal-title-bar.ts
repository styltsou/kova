/**
 * Modals leave the title bar uncovered: it still drags the window, and its window controls still
 * work, while the rest of it is inert (see `.app-titlebar` in `theme.css`). These helpers tell
 * the title bar when a modal is open and keep a press on it from dismissing the modal.
 */

let openModals = 0;

/** Marks the document while at least one modal overlay is mounted. Returns the cleanup. */
export function markModalOpen(): () => void {
  openModals += 1;
  document.documentElement.dataset.modalOpen = "";
  return () => {
    openModals -= 1;
    if (openModals === 0) delete document.documentElement.dataset.modalOpen;
  };
}

/** For a modal's `onPointerDownOutside`: dragging the title bar or a window control keeps it open. */
export function keepOpenOnTitleBar(event: Event): void {
  const target = event.target;
  if (target instanceof Element && target.closest(".app-titlebar")) event.preventDefault();
}
