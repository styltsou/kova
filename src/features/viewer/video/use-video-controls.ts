import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from "react";

export const stopPlayerEvent = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** Fullscreen belongs to the player element, not the viewer or the window. */
export function useVideoControls(onInteractionChange?: (active: boolean) => void) {
  const playerRef = useRef<HTMLDivElement>(null);
  const controlsHovered = useRef(false);
  const [controlsPressed, setControlsPressed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => () => onInteractionChange?.(false), [onInteractionChange]);
  useEffect(() => {
    const update = () => {
      // Entering fullscreen can move the bar without sending a pointerleave.
      controlsHovered.current = false;
      onInteractionChange?.(false);
      setFullscreen(document.fullscreenElement === playerRef.current);
    };
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, [onInteractionChange]);

  // A stationary pointer can rest on the fullscreen bar, but a held slider is still in use.
  useEffect(() => {
    if (!controlsPressed) return;
    const release = () => setControlsPressed(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
    };
  }, [controlsPressed]);

  const toggleFullscreen = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (document.fullscreenElement === player)
      void document.exitFullscreen().catch(() => undefined);
    else void player.requestFullscreen().catch(() => undefined);
  }, []);

  const events: HTMLAttributes<HTMLDivElement> = {
    onPointerDown: (event) => {
      stopPlayerEvent(event);
      setControlsPressed(true);
    },
    onDoubleClick: stopPlayerEvent,
    onPointerEnter: () => {
      if (fullscreen) return;
      controlsHovered.current = true;
      onInteractionChange?.(true);
    },
    onPointerLeave: (event) => {
      controlsHovered.current = false;
      if (
        !event.currentTarget.contains(document.activeElement) ||
        !document.activeElement?.matches(":focus-visible")
      )
        onInteractionChange?.(false);
    },
    onFocusCapture: (event) => {
      if (!controlsPressed && event.target.matches(":focus-visible")) onInteractionChange?.(true);
    },
    onBlurCapture: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget))
        onInteractionChange?.(controlsHovered.current);
    },
  };
  return { playerRef, controlsPressed, fullscreen, toggleFullscreen, events };
}
