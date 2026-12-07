import { useEffect, useRef } from "react";
import type { PointerEvent } from "react";
import {
  clampSidebarWidth,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  useUIStore,
} from "@/stores/ui-store";

interface ResizeSession {
  pointer: number;
  startX: number;
  startWidth: number;
  width: number;
  shell: HTMLElement;
  handle: HTMLElement;
  sidebar: HTMLElement;
  gallery: HTMLElement | null;
  breadcrumb: HTMLElement | null;
  history: HTMLElement | null;
  rule: HTMLElement | null;
  frame: number | null;
}

function beginResize(handle: HTMLElement, pointer: number, x: number): ResizeSession | null {
  const shell = handle.closest<HTMLElement>("[data-sidebar-open]");
  const sidebar = shell?.querySelector<HTMLElement>(".app-sidebar");
  if (!shell || !sidebar) return null;
  const width = useUIStore.getState().sidebarWidth;
  shell.dataset.sidebarResizing = "";
  return {
    pointer,
    startX: x,
    startWidth: width,
    width,
    shell,
    handle,
    sidebar,
    gallery: shell.querySelector(".app-gallery"),
    breadcrumb: shell.querySelector(".app-titlebar-breadcrumb"),
    history: shell.querySelector(".app-titlebar-history"),
    rule: shell.querySelector(".app-titlebar-rule"),
    frame: null,
  };
}

/** Direct styles avoid a React render or inherited-variable update on every pointer move.
 * Width really changes during resizing; text and photos are never scaled. */
function preview(session: ResizeSession) {
  const width = `${session.width}px`;
  session.sidebar.style.width = width;
  session.handle.style.left = `calc(${width} - var(--sidebar-resize-hit-width) / 2)`;
  if (session.gallery) {
    session.gallery.style.width = `calc(100% - ${width})`;
    session.gallery.style.transform = `translateX(${width})`;
  }
  if (session.breadcrumb) {
    session.breadcrumb.style.width = `calc(100% - (${width} - var(--titlebar-leading-width)))`;
    session.breadcrumb.style.transform = `translateX(calc(${width} - var(--titlebar-leading-width)))`;
  }
  if (session.history) {
    session.history.style.transform = `translateX(calc(${width} - var(--titlebar-leading-width) - var(--titlebar-control-inset)))`;
  }
  if (session.rule) session.rule.style.transform = `translateX(${width})`;
  session.handle.setAttribute("aria-valuenow", String(session.width));
}

function finish(session: ResizeSession, commit: boolean) {
  if (session.frame !== null) cancelAnimationFrame(session.frame);
  const width = commit ? session.width : session.startWidth;
  // Commit once, before clearing previews, so there is no frame at the previous width.
  session.shell.style.setProperty("--sidebar-width", `${width}px`);
  if (commit) useUIStore.getState().setSidebarWidth(width);
  for (const element of [
    session.sidebar,
    session.gallery,
    session.breadcrumb,
    session.history,
    session.rule,
  ]) {
    element?.style.removeProperty("width");
    element?.style.removeProperty("transform");
  }
  session.handle.style.removeProperty("left");
  session.handle.setAttribute("aria-valuenow", String(width));
  // Flush the final geometry while tracking transitions are disabled, including keyboard resize.
  void session.sidebar.offsetWidth;
  delete session.shell.dataset.sidebarResizing;
  if (session.pointer >= 0 && session.handle.hasPointerCapture(session.pointer))
    session.handle.releasePointerCapture(session.pointer);
}

export function SidebarResizeHandle() {
  const width = useUIStore((state) => state.sidebarWidth);
  const active = useRef<ResizeSession | null>(null);

  useEffect(() => {
    const cancel = () => {
      const session = active.current;
      active.current = null;
      if (session) finish(session, false);
    };
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, []);

  const update = (event: PointerEvent<HTMLDivElement>) => {
    const session = active.current;
    if (!session || session.pointer !== event.pointerId) return;
    session.width = clampSidebarWidth(session.startWidth + event.clientX - session.startX);
    if (session.frame === null) {
      session.frame = requestAnimationFrame(() => {
        session.frame = null;
        preview(session);
      });
    }
  };

  const end = (pointer: number, commit: boolean) => {
    const session = active.current;
    if (!session || session.pointer !== pointer) return;
    active.current = null;
    finish(session, commit);
  };

  return (
    <div
      role="separator"
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-controls="app-sidebar"
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuemax={MAX_SIDEBAR_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      data-no-drag=""
      className="app-sidebar-resize absolute inset-y-0 z-35 cursor-col-resize touch-none outline-none"
      onPointerDown={(event) => {
        if (event.button !== 0 || active.current) return;
        event.preventDefault();
        event.stopPropagation();
        active.current = beginResize(event.currentTarget, event.pointerId, event.clientX);
        if (active.current) {
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={update}
      onPointerUp={(event) => {
        update(event);
        end(event.pointerId, true);
      }}
      onPointerCancel={(event) => end(event.pointerId, false)}
      onLostPointerCapture={(event) => end(event.pointerId, false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && active.current) {
          event.preventDefault();
          event.stopPropagation();
          end(active.current.pointer, false);
          return;
        }
        const step = event.shiftKey ? 50 : 10;
        const next =
          event.key === "Home"
            ? MIN_SIDEBAR_WIDTH
            : event.key === "End"
              ? MAX_SIDEBAR_WIDTH
              : event.key === "ArrowLeft"
                ? width - step
                : event.key === "ArrowRight"
                  ? width + step
                  : null;
        if (next === null || active.current) return;
        event.preventDefault();
        event.stopPropagation();
        const session = beginResize(event.currentTarget, -1, 0);
        if (session) {
          session.width = clampSidebarWidth(next);
          preview(session);
          finish(session, true);
        }
      }}
    />
  );
}
