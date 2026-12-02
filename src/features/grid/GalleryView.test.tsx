import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalleryView } from "@/features/grid/GalleryView";
import { computeGridLayout, GRID_GAP } from "@/features/grid/layout";
import type { GalleryItem } from "@/features/grid/items";
import { useAppShortcuts } from "@/hooks/use-app-shortcuts";
import { trashImages } from "@/lib/bindings";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  setVisible: vi.fn(async () => undefined),
  trashImages: vi.fn(async () => ({ trashed: [], failed: [] })),
}));

const FOLDER = "/home/user/Many";
const items: GalleryItem[] = Array.from({ length: 400 }, (_, index) => ({
  kind: "image",
  entry: {
    path: `${FOLDER}/photo-${index}.jpg`,
    name: `photo-${index}.jpg`,
    size: 1,
    modifiedAtMs: 1,
    kind: "jpeg",
  },
}));

const viewport = { width: 1200, height: 700 };
const observers = new Set<() => void>();

class ControllableResizeObserver {
  private readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  observe() {
    observers.add(this.callback);
    this.callback();
  }
  unobserve() {
    observers.delete(this.callback);
  }
  disconnect() {
    observers.delete(this.callback);
  }
}

const restore: Array<() => void> = [];

function stubSize(property: string, value: () => number) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, property);
  Object.defineProperty(HTMLElement.prototype, property, { configurable: true, get: value });
  restore.push(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, property, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[property];
  });
}

function resizeTo(width: number) {
  viewport.width = width;
  act(() => {
    for (const notify of observers) notify();
  });
}

/** Row offsets and heights as laid out: `translateY(n px)` plus the inline height. */
function rows(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[style*='translateY']")].map((row) => ({
    top: Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)?.[1]),
    height: Number.parseFloat(row.style.height),
  }));
}

function expectContiguous(container: HTMLElement, tileSize: number) {
  const laidOut = rows(container);
  expect(laidOut.length).toBeGreaterThan(1);
  laidOut.forEach((row, index) => {
    expect(row.height).toBe(tileSize);
    // No overlap and no stray gap: every row sits exactly one stride below the previous one.
    expect(row.top).toBe((laidOut[0]?.top ?? 0) + index * (tileSize + GRID_GAP));
  });
}

describe("grid layout across window resizes", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => viewport.width);
    stubSize("clientHeight", () => viewport.height);
    stubSize("offsetWidth", () => viewport.width);
    stubSize("offsetHeight", () => viewport.height);
    viewport.width = 1200;
  });

  afterEach(() => {
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  it("keeps rows contiguous when the window narrows and widens", () => {
    const { container } = render(
      <GalleryView
        folderPath={FOLDER}
        items={items}
        metadata={undefined}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={() => undefined}
        onOpenFolderDialog={() => undefined}
      />,
    );

    const thumbnailSize = useUIStore.getState().thumbnailSize;
    expectContiguous(container, computeGridLayout(1200, thumbnailSize).tileSize);

    // 1200 → 1210 → 1250 → 1300 keeps six columns while the tile size changes. A continuous
    // corner drag spends most of its time like this, and it is what left stale row offsets.
    for (const width of [1210, 1250, 1300, 900, 1017, 640, 1500, 1200]) {
      resizeTo(width);
      expectContiguous(container, computeGridLayout(width, thumbnailSize).tileSize);
    }
  });

  it("keeps rows contiguous when the grid zoom changes", () => {
    const { container } = render(
      <GalleryView
        folderPath={FOLDER}
        items={items}
        metadata={undefined}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={() => undefined}
        onOpenFolderDialog={() => undefined}
      />,
    );

    for (const size of [260, 120, 180]) {
      act(() => useUIStore.getState().setThumbnailSize(size));
      expectContiguous(container, computeGridLayout(1200, size).tileSize);
    }
  });
});

function Harness({ list }: { list: GalleryItem[] }) {
  useAppShortcuts({ items: list, onOpenFolder: () => undefined });
  return (
    <GalleryView
      folderPath={FOLDER}
      items={list}
      metadata={undefined}
      isLoading={false}
      error={null}
      onRetry={() => undefined}
      onOpenFolder={() => undefined}
      onOpenFolderDialog={() => undefined}
    />
  );
}

describe("select all and delete at scale", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => 1200);
    stubSize("clientHeight", () => 700);
    stubSize("offsetWidth", () => 1200);
    stubSize("offsetHeight", () => 700);
  });

  afterEach(() => {
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  it("trashes 100,000 selected photos in one call, quickly", () => {
    const big: GalleryItem[] = Array.from({ length: 100_000 }, (_, index) => ({
      kind: "image",
      entry: {
        path: `${FOLDER}/big-${index}.jpg`,
        name: `big-${index}.jpg`,
        size: 1,
        modifiedAtMs: 1,
        kind: "jpeg",
      },
    }));
    vi.mocked(trashImages).mockClear();

    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness list={big} />
      </QueryClientProvider>,
    );

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(useUIStore.getState().selectedPaths).toHaveLength(100_000);

    const grid = container.querySelector<HTMLElement>("[data-gallery-index]")?.closest("[role]");
    const target = grid ?? container.firstElementChild ?? container;
    const start = performance.now();
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    const elapsed = performance.now() - start;
    console.info(`Delete handler on 100,000 items: ${elapsed.toFixed(1)} ms`);

    expect(trashImages).toHaveBeenCalledTimes(1);
    expect(vi.mocked(trashImages).mock.calls[0]?.[0]).toHaveLength(100_000);
    expect(elapsed).toBeLessThan(1_000);
  });
});
