import * as React from "react";
import { createPortal } from "react-dom";
import { GLASS } from "@/lib/glass";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { cn } from "@/lib/utils";

const GAP_GRACE_MS = 100;
type Target = { owner: HTMLElement; label: React.ReactNode; x: number; y: number };
interface Controller {
  enter: (target: Target) => void;
  leave: (owner: HTMLElement) => void;
  dismiss: (owner?: HTMLElement) => void;
}
const CursorTooltipContext = React.createContext<Controller | null>(null);
export const useCursorTooltip = () => React.useContext(CursorTooltipContext);

/** One persistent surface: changing tiles never replaces its DOM node or glass layer. */
export function CursorTooltipProvider({
  children,
  delay,
  skipDelay,
}: {
  children: React.ReactNode;
  delay: number;
  skipDelay: number;
}) {
  const [shown, setShown] = React.useState<Target | null>(null);
  const target = React.useRef<Target | null>(null);
  const visible = React.useRef(false);
  const warmUntil = React.useRef(0);
  const openTimer = React.useRef<number | undefined>(undefined);
  const closeTimer = React.useRef<number | undefined>(undefined);
  const frame = React.useRef<number | undefined>(undefined);
  const bubble = React.useRef<HTMLDivElement>(null);
  const place = React.useCallback(() => {
    const node = bubble.current;
    const point = target.current;
    if (!node || !point || !visible.current) return;
    const half = node.offsetWidth / 2;
    node.style.left = `${Math.max(half + 8, Math.min(point.x, window.innerWidth - half - 8))}px`;
    node.style.top = `${Math.max(node.offsetHeight + 8, point.y - 8)}px`;
  }, []);
  const dismiss = React.useCallback((owner?: HTMLElement) => {
    if (owner && target.current?.owner !== owner) return;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    window.cancelAnimationFrame(frame.current ?? 0);
    target.current = null;
    visible.current = false;
    warmUntil.current = 0;
    setShown(null);
  }, []);
  const controller = React.useMemo<Controller>(
    () => ({
      dismiss,
      enter(next) {
        if (!hoverAllowed()) return;
        window.clearTimeout(closeTimer.current);
        const previous = target.current;
        target.current = next;
        if (visible.current) {
          if (previous?.owner !== next.owner || previous.label !== next.label) setShown(next);
          place();
          return;
        }
        if (previous?.owner === next.owner) return;
        window.clearTimeout(openTimer.current);
        const show = () => {
          if (!target.current?.owner.isConnected || !hoverAllowed()) return;
          visible.current = true;
          setShown(target.current);
        };
        if (delay === 0 || Date.now() < warmUntil.current) show();
        else openTimer.current = window.setTimeout(show, delay);
      },
      leave(owner) {
        if (target.current?.owner !== owner) return;
        window.clearTimeout(openTimer.current);
        if (!visible.current) {
          target.current = null;
          return;
        }
        warmUntil.current = Date.now() + skipDelay;
        window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(() => {
          visible.current = false;
          target.current = null;
          setShown(null);
        }, GAP_GRACE_MS);
      },
    }),
    [delay, skipDelay, dismiss, place],
  );
  React.useLayoutEffect(place, [shown, place]);
  React.useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!visible.current || !target.current || event.pointerType === "touch") return;
      target.current = { ...target.current, x: event.clientX, y: event.clientY };
      window.cancelAnimationFrame(frame.current ?? 0);
      frame.current = window.requestAnimationFrame(place);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const reset = () => dismiss();
    const stop = onHoverReset(reset);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("focusin", reset);
    window.addEventListener("scroll", reset, true);
    window.addEventListener("keydown", key);
    return () => {
      stop();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("focusin", reset);
      window.removeEventListener("scroll", reset, true);
      window.removeEventListener("keydown", key);
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      window.cancelAnimationFrame(frame.current ?? 0);
    };
  }, [dismiss, place]);
  return (
    <CursorTooltipContext.Provider value={controller}>
      {children}
      {createPortal(
        <div
          ref={bubble}
          role="tooltip"
          hidden={!shown}
          data-testid="cursor-tooltip"
          className={cn(
            GLASS,
            "pointer-events-none fixed z-50 w-max max-w-[min(20rem,calc(100vw-16px))] rounded-md px-2.5 py-1.5 text-xs select-none",
          )}
          style={{ transform: "translate(-50%, -100%)" }}
        >
          {shown?.label}
        </div>,
        document.body,
      )}
    </CursorTooltipContext.Provider>
  );
}
