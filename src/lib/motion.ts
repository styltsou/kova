/**
 * Curves for JS-driven motion (Motion). These mirror the easing tokens in
 * `src/styles/theme.css`; keep the two in sync.
 */

/** Entering or exiting: fast start, gentle settle. */
export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

/** On-screen movement: something travelling from one place to another. */
export const EASE_IN_OUT: [number, number, number, number] = [0.77, 0, 0.175, 1];

/** Panels and drawers collapsing, iOS-like. */
export const EASE_DRAWER: [number, number, number, number] = [0.32, 0.72, 0, 1];

/** Sidebar collapse, in seconds. Matches `--dur-sidebar` in `theme.css`. */
export const SIDEBAR_DURATION = 0.2;
