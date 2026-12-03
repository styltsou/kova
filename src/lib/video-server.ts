import { videoBaseUrl as askForVideoBaseUrl } from "@/lib/bindings";

let cached: Promise<string> | null = null;

/**
 * The private video server's base URL, asked for once and cached. The server stops when idle and
 * a new start has a new port and token, so call `invalidateVideoBaseUrl()` when a video request
 * fails and ask again.
 */
export function videoBaseUrl(): Promise<string> {
  if (cached === null) {
    const request = askForVideoBaseUrl();
    cached = request;
    // A failed ask must not stick: the next caller asks again.
    request.catch(() => {
      if (cached === request) cached = null;
    });
  }
  return cached;
}

/** Forget the cached base URL; the next `videoBaseUrl()` asks the backend again. */
export function invalidateVideoBaseUrl(): void {
  cached = null;
}
