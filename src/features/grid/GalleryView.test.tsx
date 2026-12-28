import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderUI, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalleryView } from "@/features/grid/GalleryView";
import {
  HOVER_PLAY_DELAY_MS,
  HOVER_PRELOAD_DELAY_MS,
} from "@/features/grid/interaction/use-hover-preview";
import { computeGridLayout, GRID_GAP, GRID_PADDING } from "@/features/grid/layout/layout";
import type { GalleryItem } from "@/features/grid/items";
import { SECTION_HEADER_HEIGHT } from "@/features/grid/layout/layout";
import { useAppShortcuts } from "@/app/shortcuts/use-app-shortcuts";
import { trashImages } from "@/lib/bindings";
import { trashSelection } from "@/features/trash/actions/trash";
import { useTrashConfirmStore } from "@/features/trash/trash-confirm-store";
import { resetUnplayablePreviews } from "@/features/grid/tiles/HoverPreview";
import { installHoverLifecycle } from "@/lib/hover";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";
import type { ImageMeta } from "@/types/gallery";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  setVisible: vi.fn(async () => undefined),
  trashImages: vi.fn(async () => ({ trashed: [], failed: [] })),
}));

vi.mock("@/lib/media/video-server", () => ({
  videoBaseUrl: vi.fn(async () => "http://127.0.0.1:4000/tok"),
  invalidateVideoBaseUrl: vi.fn(),
}));

const FOLDER = "/home/user/Many";
const render = (ui: ReactElement) => renderUI(ui, { wrapper: TooltipProvider });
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
  constructor(callback: (entries: ResizeObserverEntry[]) => void) {
    this.callback = () => callback([]);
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
    // A classic 10px scrollbar beside the content, which is then the right inset.
    stubSize("offsetWidth", () => viewport.width + 10);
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

  it("keeps the normal padding and a clear search gutter while scrolling", async () => {
    const grid = (fixedTopGutter: boolean) => (
      <GalleryView
        folderPath={FOLDER}
        items={items}
        metadata={undefined}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={() => undefined}
        onOpenFolderDialog={() => undefined}
        fixedTopGutter={fixedTopGutter}
      />
    );
    const { getByRole, rerender } = render(grid(true));
    const viewport = getByRole("region");
    expect(viewport.querySelector("div[style*='padding']")).toHaveStyle({ paddingTop: "10px" });
    expect(viewport.style.clipPath).toBe("");
    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(viewport).toHaveStyle({ clipPath: "inset(10px 0 0)" }));
    rerender(grid(false));
    expect(viewport.style.clipPath).toBe("");
    expect(viewport.scrollTop).toBe(100);
    rerender(grid(true));
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(viewport.style.clipPath).toBe(""));
  });

  it("keeps the same tile geometry when the scrollbar disappears and returns", () => {
    // The window stays the same size. Only the space taken by the scrollbar changes.
    stubSize("offsetWidth", () => 1210);
    const { getByRole, container } = render(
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
    const inner = getByRole("region").querySelector<HTMLElement>(":scope > div");
    const initialWidth = inner?.style.width;
    expect(initialWidth).toBe("min(100%, 100cqw - 10px)");
    const initialRows = rows(container);
    expect(initialRows.length).toBeGreaterThan(1);
    for (const width of [1210, 1200]) {
      resizeTo(width);
      expect(rows(container)).toEqual(initialRows);
      expect(inner?.style.width).toBe(initialWidth);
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
    // A classic 10px scrollbar beside the content, which is then the right inset.
    stubSize("offsetWidth", () => viewport.width + 10);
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
    // A classic 10px scrollbar beside the content, which is then the right inset.
    stubSize("offsetWidth", () => viewport.width + 10);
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

describe("grid scroll position across folders", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => viewport.width);
    stubSize("clientHeight", () => viewport.height);
    // A classic 10px scrollbar beside the content, which is then the right inset.
    stubSize("offsetWidth", () => viewport.width + 10);
    stubSize("offsetHeight", () => viewport.height);
    viewport.width = 1200;
    // jsdom has no Element.scrollTo, which the virtualizer uses to place a new scroll container.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value(this: HTMLElement, options: ScrollToOptions) {
        this.scrollTop = options.top ?? this.scrollTop;
      },
    });
    restore.push(() => {
      if (original) Object.defineProperty(HTMLElement.prototype, "scrollTo", original);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTo;
    });
  });

  afterEach(() => {
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  const view = (folder: string, loading = false) => (
    <GalleryView
      folderPath={folder}
      items={loading ? [] : items}
      metadata={undefined}
      isLoading={loading}
      error={null}
      onRetry={() => undefined}
      onOpenFolder={() => undefined}
      onOpenFolderDialog={() => undefined}
    />
  );

  it("starts at the top, and returns to where a folder was left only when asked", () => {
    const first = `${FOLDER}/first`;
    const second = `${FOLDER}/second`;
    const { container, getByRole, rerender } = render(view(first));
    const expectVisibleRowsAt = (offset: number) => {
      expect(getByRole("region").scrollTop).toBe(offset);
      // The grid must render rows at that offset without a follow-up browser scroll event.
      expect(
        rows(container).some(({ top, height }) => top <= offset && top + height > offset),
      ).toBe(true);
    };
    getByRole("region").scrollTop = 3000;
    fireEvent.scroll(getByRole("region"));

    rerender(view(second, true));
    rerender(view(second));
    expectVisibleRowsAt(0);

    getByRole("region").scrollTop = 500;
    fireEvent.scroll(getByRole("region"));
    // Back.
    useUIStore.setState({ restoreScroll: true });
    rerender(view(first, true));
    rerender(view(first));
    expectVisibleRowsAt(3000);

    // Forward, with the listing still cached.
    rerender(view(second));
    expectVisibleRowsAt(500);

    // The same folder reloading is not a navigation: the place is kept.
    useUIStore.setState({ restoreScroll: false });
    rerender(view(second, true));
    rerender(view(second));
    expectVisibleRowsAt(500);

    // Opened afresh, a visited folder starts at the top.
    rerender(view(first));
    expectVisibleRowsAt(0);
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
    stubSize("offsetWidth", () => 1210);
    stubSize("offsetHeight", () => 700);
  });

  afterEach(() => {
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  it("trashes 100,000 selected photos in one call, quickly", async () => {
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

    // A selection this large asks first; confirming sends every photo in one call.
    const pending = useTrashConfirmStore.getState().request;
    expect(pending?.photos).toHaveLength(100_000);
    expect(trashImages).not.toHaveBeenCalled();
    expect(elapsed).toBeLessThan(1_000);
    useTrashConfirmStore.getState().close();

    if (pending) await trashSelection(pending);
    expect(trashImages).toHaveBeenCalledTimes(1);
    expect(vi.mocked(trashImages).mock.calls[0]?.[0]).toHaveLength(100_000);
  });
});

describe("masonry layout", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE, layout: "masonry" });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => 1200);
    stubSize("clientHeight", () => 700);
    stubSize("offsetWidth", () => 1210);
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

describe("hover to play", () => {
  const clips: GalleryItem[] = ["a", "b"].map((name) => ({
    kind: "image",
    entry: {
      path: `${FOLDER}/${name}.mp4`,
      name: `${name}.mp4`,
      size: 1,
      modifiedAtMs: 1,
      kind: "mp4",
    },
  }));
  const photo: GalleryItem = {
    kind: "image",
    entry: { path: `${FOLDER}/p.jpg`, name: "p.jpg", size: 1, modifiedAtMs: 1, kind: "jpeg" },
  };
  const tiles: GalleryItem[] = [clips[0]!, photo, clips[1]!];

  function metaOf(codec?: string): Map<string, ImageMeta> {
    return new Map(
      tiles.map((item) => [
        item.entry.path,
        {
          path: item.entry.path,
          width: 1600,
          height: 900,
          orientation: 1,
          dateTakenMs: null,
          durationMs: 10_000,
          ...(codec ? { codec } : {}),
        },
      ]),
    );
  }

  let play: ReturnType<typeof vi.spyOn>;
  let disposeHover: () => void;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    resetUnplayablePreviews();
    disposeHover = installHoverLifecycle();
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => 1200);
    stubSize("clientHeight", () => 700);
    stubSize("offsetWidth", () => 1210);
    stubSize("offsetHeight", () => 700);
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  });

  afterEach(() => {
    disposeHover();
    vi.useRealTimers();
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  function renderGrid(codec?: string) {
    return render(
      <GalleryView
        folderPath={FOLDER}
        items={tiles}
        metadata={metaOf(codec)}
        isLoading={false}
        error={null}
        onRetry={() => undefined}
        onOpenFolder={() => undefined}
        onOpenFolderDialog={() => undefined}
      />,
    );
  }

  const tile = (container: HTMLElement, index: number) =>
    container.querySelector<HTMLElement>(`[data-gallery-index="${index}"]`) as HTMLElement;
  const previews = (container: HTMLElement) => container.querySelectorAll("video");
  const region = (container: HTMLElement) =>
    container.querySelector<HTMLElement>("[role='region']") as HTMLElement;

  function move(target: HTMLElement, x = 10, y = 10, buttons = 0) {
    fireEvent.pointerMove(target, { clientX: x, clientY: y, buttons, pointerType: "mouse" });
  }

  async function wait(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** Rests on tile `index` long enough to start, and lets the video element mount. */
  async function startOn(container: HTMLElement, index: number, x = 10) {
    move(tile(container, index), x);
    await wait(HOVER_PLAY_DELAY_MS);
  }

  function makePlaying(container: HTMLElement, seconds: number) {
    const element = previews(container)[0] as HTMLVideoElement;
    Object.defineProperty(element, "currentTime", { configurable: true, value: seconds });
    Object.defineProperty(element, "paused", { configurable: true, value: false });
    // The preview shows once its clock moves.
    fireEvent.timeUpdate(element);
  }

  it.each(["blur", "kova:window-pointer-left"])(
    "cancels pending video preload and playback on %s",
    async (event) => {
      const { container } = renderGrid();
      move(tile(container, 0));
      await wait(50);
      act(() => window.dispatchEvent(new Event(event)));
      await wait(HOVER_PLAY_DELAY_MS);
      expect(previews(container)).toHaveLength(0);
      expect(play).not.toHaveBeenCalled();
    },
  );

  it.each(["blur", "kova:window-pointer-left"])(
    "unloads a playing video preview on %s and restarts only after fresh movement",
    async (event) => {
      const { container } = renderGrid();
      await startOn(container, 0);
      expect(previews(container)).toHaveLength(1);
      act(() => window.dispatchEvent(new Event(event)));
      expect(previews(container)).toHaveLength(0);
      act(() => window.dispatchEvent(new Event("focus")));
      await wait(HOVER_PLAY_DELAY_MS);
      expect(previews(container)).toHaveLength(0);
      // Same coordinates as before leaving: resetting the pointer must allow a new preview.
      await startOn(container, 0);
      expect(previews(container)).toHaveLength(1);
    },
  );

  it("starts after 300 ms of the pointer resting on a video tile, and not before", async () => {
    expect(HOVER_PLAY_DELAY_MS).toBe(300);
    const { container } = renderGrid();
    move(tile(container, 0));
    await wait(HOVER_PLAY_DELAY_MS - 1);
    expect(play).not.toHaveBeenCalled();
    await wait(1);
    expect(play).toHaveBeenCalled();
    expect(previews(container)).toHaveLength(1);
    expect(tile(container, 0).querySelector("video")).not.toBeNull();
  });

  it("loads the preview, hidden and paused, 100 ms after the pointer reaches the tile", async () => {
    const { container } = renderGrid();
    move(tile(container, 0));
    await wait(HOVER_PRELOAD_DELAY_MS - 1);
    expect(previews(container)).toHaveLength(0);
    await wait(1);
    expect(previews(container)).toHaveLength(1);
    expect(previews(container)[0]).toHaveClass("opacity-0");
    expect(play).not.toHaveBeenCalled();

    // Leaving the tile unloads it.
    fireEvent.pointerLeave(region(container));
    await wait(0);
    expect(previews(container)).toHaveLength(0);
  });

  it("restarts the wait while the pointer keeps moving, and ignores pointerenter alone", async () => {
    const { container } = renderGrid();
    fireEvent.pointerEnter(tile(container, 0));
    await wait(1000);
    expect(previews(container)).toHaveLength(0);

    move(tile(container, 0), 10);
    await wait(200);
    move(tile(container, 0), 14);
    await wait(200);
    expect(play).not.toHaveBeenCalled();
    await wait(100);
    expect(play).toHaveBeenCalled();
  });

  it("never plays a photo, and plays one tile at a time", async () => {
    const { container } = renderGrid();
    await startOn(container, 1);
    expect(previews(container)).toHaveLength(0);

    await startOn(container, 0, 20);
    expect(tile(container, 0).querySelector("video")).not.toBeNull();

    move(tile(container, 2), 400);
    expect(previews(container)).toHaveLength(0);
    await wait(HOVER_PLAY_DELAY_MS);
    expect(previews(container)).toHaveLength(1);
    expect(tile(container, 2).querySelector("video")).not.toBeNull();
  });

  it("stops when the pointer leaves, and cancels a start that was pending", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    fireEvent.pointerLeave(region(container));
    expect(previews(container)).toHaveLength(0);

    move(tile(container, 0), 30);
    fireEvent.pointerLeave(region(container));
    await wait(1000);
    expect(previews(container)).toHaveLength(0);
  });

  it("stops on scroll and does not start within 200 ms after it", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    expect(previews(container)).toHaveLength(1);

    fireEvent.scroll(region(container));
    expect(previews(container)).toHaveLength(0);

    await wait(150);
    move(tile(container, 0), 50);
    await wait(1000);
    expect(previews(container)).toHaveLength(0);

    await startOn(container, 0, 60);
    expect(previews(container)).toHaveLength(1);
  });

  it("does not start when the pointer has not really moved (content scrolled under it)", async () => {
    const { container } = renderGrid();
    move(tile(container, 0), 10, 10);
    fireEvent.scroll(region(container));
    await wait(300);
    move(tile(container, 0), 10, 10);
    await wait(1000);
    expect(previews(container)).toHaveLength(0);
  });

  it("stops on a key press, but not on a modifier alone", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);

    fireEvent.keyDown(region(container), { key: "Control" });
    fireEvent.keyDown(region(container), { key: "Shift" });
    expect(previews(container)).toHaveLength(1);

    fireEvent.keyDown(region(container), { key: "ArrowRight" });
    expect(previews(container)).toHaveLength(0);
  });

  it("does not start from keyboard focus", async () => {
    const { container } = renderGrid();
    act(() => tile(container, 0).focus());
    await wait(2000);
    expect(previews(container)).toHaveLength(0);
  });

  it("is cancelled by a drag, a held button or a non-primary press", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    fireEvent.dragStart(tile(container, 0));
    expect(previews(container)).toHaveLength(0);

    move(tile(container, 0), 30);
    move(tile(container, 0), 31, 10, 1);
    await wait(1000);
    expect(previews(container)).toHaveLength(0);

    await startOn(container, 0, 40);
    expect(previews(container)).toHaveLength(1);
    fireEvent.pointerDown(tile(container, 0), { button: 2 });
    expect(previews(container)).toHaveLength(0);
  });

  it("is off with the setting, and while the viewer or Settings is open", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    expect(previews(container)).toHaveLength(1);

    act(() => useUIStore.getState().setPlayVideosOnHover(false));
    expect(previews(container)).toHaveLength(0);
    move(tile(container, 0), 70);
    await wait(1000);
    expect(previews(container)).toHaveLength(0);
    act(() => useUIStore.getState().setPlayVideosOnHover(true));

    await startOn(container, 0, 80);
    expect(previews(container)).toHaveLength(1);
    act(() => useUIStore.getState().setSettingsOpen(true));
    expect(previews(container)).toHaveLength(0);
    act(() => useUIStore.getState().setSettingsOpen(false));
    // It does not come back by itself.
    await wait(1000);
    expect(previews(container)).toHaveLength(0);

    await startOn(container, 0, 90);
    expect(previews(container)).toHaveLength(1);
    act(() => useUIStore.getState().openViewer(tiles[0]?.entry.path ?? ""));
    expect(previews(container)).toHaveLength(0);
  });

  it("skips a video this webview cannot decode", async () => {
    // jsdom answers "" to canPlayType, so a known codec reads as unplayable.
    const { container } = renderGrid("h264");
    await startOn(container, 0);
    expect(previews(container)).toHaveLength(0);
  });

  it("gives up quietly and does not try the same video again", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    expect(previews(container)).toHaveLength(1);

    await wait(1500);
    expect(previews(container)).toHaveLength(0);

    move(tile(container, 0), 120);
    await wait(1000);
    expect(previews(container)).toHaveLength(0);
  });

  it("counts the duration down while playing", async () => {
    const { container } = renderGrid();
    expect(tile(container, 0)).toHaveTextContent("0:10");
    await startOn(container, 0);
    makePlaying(container, 3.5);
    expect(tile(container, 0)).toHaveTextContent("0:07");
    expect(container.querySelector("[data-testid='hover-progress']")).not.toBeNull();
  });

  it("carries a playing preview into the viewer at the same moment", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    makePlaying(container, 4.5);

    fireEvent.click(tile(container, 0), { detail: 1 });
    expect(useUIStore.getState().videoResume).toEqual({
      path: tiles[0]?.entry.path,
      timeMs: 4500,
    });
    expect(useUIStore.getState().viewerPath).toBe(tiles[0]?.entry.path);
    expect(previews(container)).toHaveLength(0);
  });

  it("opens without a resume point when the preview has not started playing", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    fireEvent.click(tile(container, 0), { detail: 1 });
    expect(useUIStore.getState().videoResume).toBeNull();
    expect(useUIStore.getState().viewerPath).toBe(tiles[0]?.entry.path);
  });

  it("keeps playing through a Ctrl click, which only selects", async () => {
    const { container } = renderGrid();
    await startOn(container, 0);
    makePlaying(container, 2);

    fireEvent.keyDown(region(container), { key: "Control" });
    fireEvent.click(tile(container, 0), { detail: 1, ctrlKey: true });
    expect(useUIStore.getState().selectedPaths).toEqual([tiles[0]?.entry.path]);
    expect(useUIStore.getState().viewerPath).toBeNull();
    expect(useUIStore.getState().videoResume).toBeNull();
    expect(previews(container)).toHaveLength(1);
  });

  it("works in the masonry layout too", async () => {
    useUIStore.setState({ layout: "masonry" });
    const { container } = renderGrid();
    await startOn(container, 2);
    expect(tile(container, 2).querySelector("video")).not.toBeNull();
  });
});

describe("empty and error states", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    stubSize("clientWidth", () => viewport.width);
    stubSize("clientHeight", () => viewport.height);
    stubSize("offsetWidth", () => viewport.width + 10);
    stubSize("offsetHeight", () => viewport.height);
  });

  afterEach(() => {
    observers.clear();
    for (const undo of restore.splice(0)) undo();
    vi.unstubAllGlobals();
  });

  function renderState({
    error = null,
    items: list = [],
    allPhotos = false,
    onOpenFolder = () => undefined,
    onOpenFolderDialog = () => undefined,
  }: {
    error?: { code: string; message: string } | null;
    items?: GalleryItem[];
    allPhotos?: boolean;
    onOpenFolder?: (path: string) => void;
    onOpenFolderDialog?: () => void;
  }) {
    return render(
      <GalleryView
        folderPath={FOLDER}
        items={list}
        metadata={undefined}
        isLoading={false}
        error={error}
        onRetry={() => undefined}
        onOpenFolder={onOpenFolder}
        onOpenFolderDialog={onOpenFolderDialog}
        allPhotos={allPhotos}
      />,
    );
  }

  it("offers the parent folder when the open folder is gone", () => {
    const onOpenFolder = vi.fn();
    const { getByRole, getByText } = renderState({
      error: { code: "notFound", message: "This location no longer exists." },
      onOpenFolder,
    });

    expect(getByRole("heading", { name: "This folder no longer exists" })).toBeInTheDocument();
    expect(getByText("It was moved or deleted while Kova had it open.")).toBeInTheDocument();
    expect(getByRole("button", { name: "Try again" })).toBeInTheDocument();
    fireEvent.click(getByRole("button", { name: "Go to parent folder" }));
    expect(onOpenFolder).toHaveBeenCalledWith("/home/user");
  });

  it("names a permission failure and offers another folder", () => {
    const onOpenFolderDialog = vi.fn();
    const { getByRole, getByText } = renderState({
      error: {
        code: "permissionDenied",
        message: "Kova does not have permission to open this location.",
      },
      onOpenFolderDialog,
    });

    expect(getByRole("heading", { name: "Kova can't open this folder" })).toBeInTheDocument();
    expect(getByText("Kova does not have permission to open this location.")).toBeInTheDocument();
    fireEvent.click(getByRole("button", { name: "Open another folder" }));
    expect(onOpenFolderDialog).toHaveBeenCalled();
  });

  it("keeps the generic error for any other failure", () => {
    const { getByRole, getByText } = renderState({
      error: { code: "internal", message: "Something went wrong." },
    });

    expect(getByRole("heading", { name: "This folder could not be opened" })).toBeInTheDocument();
    expect(getByText("Something went wrong.")).toBeInTheDocument();
    expect(getByRole("button", { name: "Open another folder" })).toBeInTheDocument();
  });

  it("does not call All photos a folder when it fails", () => {
    const { getByRole, getByText } = renderState({
      error: { code: "notFound", message: "This location no longer exists." },
      allPhotos: true,
    });

    expect(getByRole("heading", { name: "Couldn't load your photos" })).toBeInTheDocument();
    expect(getByText("This location no longer exists.")).toBeInTheDocument();
    expect(getByRole("button", { name: "Open another folder" })).toBeInTheDocument();
  });

  it("mentions only photos in a build without videos", () => {
    window.__KOVA_VIDEO__ = false;
    const { getByRole, queryByText } = renderState({});

    expect(getByRole("heading", { name: "No photos here" })).toBeInTheDocument();
    expect(queryByText(/video/i)).not.toBeInTheDocument();
  });

  it("says no photos or videos rather than calling a folder empty", () => {
    const { getByRole } = renderState({});

    expect(getByRole("heading", { name: "No photos or videos here" })).toBeInTheDocument();
    expect(getByRole("button", { name: "Open folder" })).toBeInTheDocument();
  });
});
