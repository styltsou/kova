declare global {
  interface Window {
    /** Set by Rust before the page's own scripts run (`features_plugin` in src-tauri/src/lib.rs). */
    __KOVA_VIDEO__?: boolean;
  }
}

/**
 * Whether this build supports videos. The `video` Cargo feature is the only switch: without it
 * Rust never returns a video file, and the interface leaves out what only concerns videos.
 */
export function videoSupport(): boolean {
  return window.__KOVA_VIDEO__ === true;
}

/** "photos or videos" where videos are supported, else "photos". */
export function mediaNoun(joiner: "and" | "or"): string {
  return videoSupport() ? `photos ${joiner} videos` : "photos";
}
