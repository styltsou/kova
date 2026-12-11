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
    let reading = false;
    let readAgain = false;

    // A drag-resize sends a resize event every frame, and this hook's state is read at the top of
    // the app. So one read at a time (with one more after it if events came in meanwhile), and the
    // state changes only when a value did: otherwise every frame of a resize re-rendered the app.
    const sync = async () => {
      if (reading) {
        readAgain = true;
        return;
      }
      reading = true;
      try {
        do {
          readAgain = false;
          const [maximized, fullscreen, resizable] = await Promise.all([
            appWindow.isMaximized(),
            appWindow.isFullscreen(),
            appWindow.isResizable(),
          ]);
          if (disposed) return;
          setState((previous) =>
            previous.maximized === maximized &&
            previous.fullscreen === fullscreen &&
            previous.resizable === resizable
              ? previous
              : { maximized, fullscreen, resizable },
          );
        } while (readAgain);
      } catch (error) {
        console.warn("Could not read window state:", error);
      } finally {
        reading = false;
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
