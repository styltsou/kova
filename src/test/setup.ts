import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { applyTheme } from "@/lib/theme";
import { queryClient } from "@/lib/query/query-client";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useDragStore } from "@/features/drag/drag-store";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { useTrashConfirmStore } from "@/features/trash/trash-confirm-store";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";

// The whole app renders in each integration test; under parallel load a query can wait longer
// than the 1s default.
configure({ asyncUtilTimeout: 5_000 });

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia,
});

class ResizeObserverMock {
  observe() {
    return undefined;
  }

  unobserve() {
    return undefined;
  }

  disconnect() {
    return undefined;
  }
}

globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

Object.defineProperty(Element.prototype, "hasPointerCapture", {
  configurable: true,
  value: () => false,
});
Object.defineProperty(Element.prototype, "setPointerCapture", {
  configurable: true,
  value: () => undefined,
});
Object.defineProperty(Element.prototype, "releasePointerCapture", {
  configurable: true,
  value: () => undefined,
});
Object.defineProperty(Element.prototype, "scrollIntoView", {
  configurable: true,
  value: () => undefined,
});

beforeEach(async () => {
  // Most tests cover a build with videos; the ones for a build without them turn this off.
  window.__KOVA_VIDEO__ = true;
  // Component tests represent an active app window; jsdom has no window manager.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  // Imported here, not at the top: these import the bindings, which a test file may mock, and
  // the mock only applies to modules loaded after it is registered.
  const { INITIAL_SEARCH_STATE, useSearchStore } = await import("@/features/search/search-store");
  const { useInstallStore } = await import("@/features/search/use-search-status");
  useSearchStore.setState({ ...INITIAL_SEARCH_STATE });
  const { INITIAL_PALETTE_STATE, usePaletteStore } =
    await import("@/features/palette/palette-store");
  usePaletteStore.setState({ ...INITIAL_PALETTE_STATE });
  useInstallStore.setState({ progress: null, error: null });
  localStorage.clear();
  useUIStore.setState({ ...INITIAL_UI_STATE });
  useToastStore.setState({ toast: null });
  useUndoStore.getState().clear();
  useFolderActionStore.setState({ request: null, flatteningPaths: [] });
  useTrashConfirmStore.setState({ request: null });
  // A drop settles a moment after it lands; a test that ends sooner must not hand its lifted and
  // leaving photos to the next one.
  useDragStore.setState({ drag: null, leaving: [], carried: {} });
  delete document.body.dataset.photoDrag;
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: 0 } });
  applyTheme("light");
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.theme;
});
