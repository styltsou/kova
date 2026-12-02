import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalleryView } from "@/features/grid/GalleryView";
import { computeGridLayout, GRID_GAP, GRID_PADDING } from "@/features/grid/layout";
import type { GalleryItem } from "@/features/grid/items";
import { SECTION_HEADER_HEIGHT } from "@/features/grid/SectionHeader";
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
  let top = laidOut[0]?.top ?? 0;
  for (const row of laidOut) {
    expect([tileSize, SECTION_HEADER_HEIGHT]).toContain(row.height);
    // No overlap and no stray gap: every row sits exactly one stride below the previous one.
    expect(row.top).toBe(top);
    top += row.height === SECTION_HEADER_HEIGHT ? SECTION_HEADER_HEIGHT : tileSize + GRID_GAP;
  }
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

describe("folder sections", () => {
  // Sections of 1, 2, 3, ... photos, so headers fall at irregular rows.
  const grouped: GalleryItem[] = Array.from({ length: 12 }, (_, section) =>
    Array.from({ length: section + 1 }, (_, index): GalleryItem => {
      const name = `${section}-${index}.jpg`;
      const folder = section === 0 ? "" : `2024/trip-${section}`;
      return {
        kind: "image",
        folder,
        entry: {
          path: `${FOLDER}/${folder}/${name}`,
          name,
          size: 1,
          modifiedAtMs: 1,
          kind: "jpeg",
        },
      };
    }),
  ).flat();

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

  function renderGrouped(onOpenFolder: (path: string) => void = () => undefined) {
    return render(
      <GalleryView
        folderPath={FOLDER}
        items={grouped}
        metadata={undefined}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={onOpenFolder}
        onOpenFolderDialog={() => undefined}
        allPhotos
      />,
    );
  }

  it("keeps header and tile rows contiguous across resizes and zoom", () => {
    const { container } = renderGrouped();
    const thumbnailSize = useUIStore.getState().thumbnailSize;
    for (const width of [1200, 1250, 640, 1500]) {
      resizeTo(width);
      expectContiguous(container, computeGridLayout(width, thumbnailSize).tileSize);
    }
    act(() => useUIStore.getState().setThumbnailSize(120));
    expectContiguous(container, computeGridLayout(1500, 120).tileSize);

    act(() => useUIStore.getState().setGroupByFolder(false));
    expect(container.querySelector("h2")).toBeNull();
    expectContiguous(container, computeGridLayout(1500, 120).tileSize);
  });

  it("opens a section's folder from its header and skips headers with the arrows", () => {
    const onOpenFolder = vi.fn();
    const { getByRole } = renderGrouped(onOpenFolder);

    expect(getByRole("heading", { level: 2, name: "Many 1 photo" })).toBeInTheDocument();
    fireEvent.click(getByRole("button", { name: "2024 › trip-1 2 photos" }));
    expect(onOpenFolder).toHaveBeenCalledWith(`${FOLDER}/2024/trip-1`);
    expect(useUIStore.getState().selectedPaths).toEqual([]);

    act(() => useUIStore.getState().setFocusedPath(grouped[0]?.entry.path ?? null));
    const region = getByRole("region");
    fireEvent.keyDown(region, { key: "ArrowDown" });
    expect(useUIStore.getState().focusedPath).toBe(grouped[1]?.entry.path);
    fireEvent.keyDown(region, { key: "ArrowDown" });
    expect(useUIStore.getState().focusedPath).toBe(grouped[3]?.entry.path);
  });
});

describe("reorder anchoring", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE, groupByFolder: false });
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

  const view = (list: GalleryItem[]) => (
    <GalleryView
      folderPath={`${FOLDER}/anchor`}
      items={list}
      metadata={undefined}
      isLoading={false}
      error={null}
      onRetry={() => undefined}
      onOpenFolder={() => undefined}
      onOpenFolderDialog={() => undefined}
      allPhotos
    />
  );

  /** Where a photo's row sits relative to the top of the view. */
  function onScreen(region: HTMLElement, index: number) {
    const { columns, tileSize } = computeGridLayout(1200, useUIStore.getState().thumbnailSize);
    const row = Math.floor(index / columns);
    return GRID_PADDING + row * (tileSize + GRID_GAP) - region.scrollTop;
  }

  it("holds the first visible photo, or a visible focused one, in place", () => {
    const { getByRole, rerender } = render(view(items));
    const region = getByRole("region");
    const { columns, tileSize } = computeGridLayout(1200, useUIStore.getState().thumbnailSize);
    region.scrollTop = 10 * (tileSize + GRID_GAP) + 30;
    fireEvent.scroll(region);

    const first = 10 * columns;
    const before = onScreen(region, first);
    const reversed = [...items].reverse();
    rerender(view(reversed));
    expect(onScreen(region, items.length - 1 - first)).toBe(before);

    const focused = reversed[items.length - 1 - first + columns];
    act(() => useUIStore.getState().setFocusedPath(focused?.entry.path ?? null));
    const was = onScreen(region, reversed.indexOf(focused as GalleryItem));
    rerender(view(items));
    expect(onScreen(region, items.indexOf(focused as GalleryItem))).toBe(was);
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

describe("masonry layout", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE, layout: "masonry" });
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

  const meta = new Map(
    items.map((item, index) => [
      item.entry.path,
      {
        path: item.entry.path,
        // Photo 0 is portrait, photo 1 landscape; the rest are square.
        width: index === 0 ? 1000 : index === 1 ? 2000 : 1000,
        height: index === 0 ? 2000 : index === 1 ? 1000 : 1000,
        orientation: 1,
        dateTakenMs: null,
      },
    ]),
  );

  function renderMasonry() {
    return render(
      <GalleryView
        folderPath={FOLDER}
        items={items}
        metadata={meta}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={() => undefined}
        onOpenFolderDialog={() => undefined}
      />,
    );
  }

  function box(container: HTMLElement, index: number) {
    const tile = container.querySelector<HTMLElement>(`[data-gallery-index="${index}"]`);
    const wrapper = tile?.parentElement;
    return {
      left: Number.parseFloat(wrapper?.style.left ?? "NaN"),
      top: Number.parseFloat(wrapper?.style.top ?? "NaN"),
      width: Number.parseFloat(wrapper?.style.width ?? "NaN"),
      height: Number.parseFloat(wrapper?.style.height ?? "NaN"),
    };
  }

  it("keeps the column width and gives each photo a height from its shape", () => {
    const { container } = renderMasonry();
    const { tileSize } = computeGridLayout(1200, useUIStore.getState().thumbnailSize);

    const portrait = box(container, 0);
    const landscape = box(container, 1);
    expect(portrait.width).toBe(tileSize);
    expect(landscape.width).toBe(tileSize);
    expect(portrait.height).toBeGreaterThan(landscape.height);
    expect(portrait.height).toBeGreaterThan(tileSize);
    expect(landscape.height).toBeLessThan(tileSize);
  });

  it("renders only the tiles near the viewport", () => {
    const { container } = renderMasonry();
    const rendered = container.querySelectorAll("[data-gallery-index]").length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(items.length);
  });

  it("moves Up and Down within a column", () => {
    const { container, getByRole } = renderMasonry();
    const { columns } = computeGridLayout(1200, useUIStore.getState().thumbnailSize);
    expect(columns).toBeGreaterThan(1);

    act(() => useUIStore.getState().setFocusedPath(items[0]?.entry.path ?? null));
    const region = getByRole("region");
    const startLeft = box(container, 0).left;

    fireEvent.keyDown(region, { key: "ArrowDown" });
    const focused = useUIStore.getState().focusedPath;
    const index = items.findIndex((item) => item.entry.path === focused);
    expect(index).toBeGreaterThan(0);
    expect(box(container, index).left).toBe(startLeft);
    expect(box(container, index).top).toBeGreaterThan(box(container, 0).top);

    fireEvent.keyDown(region, { key: "ArrowUp" });
    expect(useUIStore.getState().focusedPath).toBe(items[0]?.entry.path);

    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(useUIStore.getState().focusedPath).toBe(items[1]?.entry.path);
  });
});
