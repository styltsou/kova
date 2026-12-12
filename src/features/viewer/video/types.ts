import type { ReactNode, RefObject } from "react";

/** Handles a viewer key for the player. Returns true when the key was used. */
export type VideoKeyHandler = (event: KeyboardEvent) => boolean;

export interface VideoPlayerProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The viewer's chrome state: the bar shows and hides with the toolbar. */
  controls: boolean;
  infoOpen?: boolean;
  /** The viewer fills this with the player's key handler. */
  keysRef?: RefObject<VideoKeyHandler | null>;
  /** The `<video>` element, rendered inside the element that goes fullscreen. */
  children: ReactNode;
  /** Only the player subtree is visible in fullscreen; otherwise Viewer owns the rail. */
  rail?: ReactNode;
  onInteractionChange?: (active: boolean) => void;
}
