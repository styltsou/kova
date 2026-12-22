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
  /**
   * The viewer's thumbnail rail lies over the bottom of the video in the window, so the bar
   * floats above it. Fullscreen shows no rail.
   */
  railBelow?: boolean;
  onInteractionChange?: (active: boolean) => void;
  /** Whether the bar is shown: the windowed rail shows and hides with it. */
  onControlsChange?: (shown: boolean) => void;
}
