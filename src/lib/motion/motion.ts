/**
 * Curves for JS-driven motion (Motion). These mirror the easing tokens in
 * `src/styles/theme.css`; keep the two in sync.
 */

/** Entering or exiting: fast start, gentle settle. */
export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

/** On-screen movement: something travelling from one place to another. */
export const EASE_IN_OUT: [number, number, number, number] = [0.77, 0, 0.175, 1];
