import { useEffect, useRef, useState } from "react";

/**
 * Delays before retrying a thumbnail that failed. When you scroll fast, Rust drops queued
 * thumbnail jobs for tiles that have left the screen; a tile still mounted (or mounted again)
 * can receive that drop as an error. Its retry is not dropped, because by then it is reported
 * as visible. A thumbnail that fails every time shows "Preview unavailable".
 */
export const THUMBNAIL_RETRY_DELAYS_MS = [400, 1500] as const;

/**
 * Retries a failed thumbnail with the delays above. `src` is the URL to request; a retry adds a
 * query string (Rust ignores it; it only makes the webview request again). When every retry has
 * failed, `onExhausted` is called once.
 */
export function useThumbnailRetry(src: string, onExhausted: () => void) {
  const [retry, setRetry] = useState<{ src: string; count: number } | null>(null);
  const retries = retry?.src === src ? retry.count : 0;
  const imgSrc = retries > 0 ? `${src}&retry=${retries}` : src;
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onError = () => {
    const delay = THUMBNAIL_RETRY_DELAYS_MS[retries];
    if (delay === undefined) {
      onExhausted();
      return;
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRetry({ src, count: retries + 1 }), delay);
  };

  return { imgSrc, retries, onError };
}
