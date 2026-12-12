import { useCallback, useEffect, useRef, useState } from "react";

const CHROME_HIDE_MS = 2_000;

/** Show controls on activity and hide them after two idle seconds. */
export function useViewerChrome() {
  const [chromeVisible, setChromeVisible] = useState(true);
  const hideTimer = useRef<number | null>(null);
  const showChrome = useCallback(() => {
    setChromeVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChromeVisible(false), CHROME_HIDE_MS);
  }, []);

  useEffect(() => {
    showChrome();
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [showChrome]);

  return { chromeVisible, showChrome };
}
