import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  resizable: boolean;
}

const INITIAL: WindowState = { maximized: false, fullscreen: false, resizable: false };

/** Track maximized/fullscreen/resizable so the frame and resize handles can follow them. */
export function useWindowState(): WindowState {
  const [state, setState] = useState<WindowState>(INITIAL);

  useEffect(() => {
    if (!isTauri()) return;
    const appWindow = getCurrentWindow();
    let disposed = false;
    let request = 0;

    const sync = async () => {
      const current = ++request;
      try {
        const [maximized, fullscreen, resizable] = await Promise.all([
          appWindow.isMaximized(),
          appWindow.isFullscreen(),
          appWindow.isResizable(),
        ]);
        if (!disposed && current === request) setState({ maximized, fullscreen, resizable });
      } catch (error) {
        console.warn("Could not read window state:", error);
      }
    };

    const subscriptions = [
      appWindow.onResized(() => void sync()),
      appWindow.onFocusChanged(() => void sync()),
    ].map((subscription) =>
      subscription.catch((error: unknown) => {
        console.warn("Could not watch window state:", error);
        return () => undefined;
      }),
    );
    void sync();

    return () => {
      disposed = true;
      for (const subscription of subscriptions) {
        void subscription.then((unlisten) => unlisten());
      }
    };
  }, []);

  return state;
}
