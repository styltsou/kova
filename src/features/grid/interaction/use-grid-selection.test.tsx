import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GalleryItem } from "@/features/grid/items";
import { useGridSelection } from "@/features/grid/interaction/use-grid-selection";
import { useUIStore } from "@/stores/ui-store";

const clip: GalleryItem = {
  kind: "image",
  entry: { path: "/photos/clip.mp4", name: "clip.mp4", kind: "mp4", size: 1, modifiedAtMs: 1 },
};
const folder: GalleryItem = {
  kind: "folder",
  entry: { path: "/photos/folder", name: "folder", imageCount: null },
};
const items = [clip, folder];

function props() {
  return {
    items,
    indexByPath: new Map(items.map((item, index) => [item.entry.path, index])),
    onOpenFolder: vi.fn(),
    previewing: null as string | null,
    previewReader: { current: () => 1_000 },
  };
}

describe("grid selection callback", () => {
  it("keeps its identity but opens folders with the latest handler", () => {
    const initial = props();
    const { result, rerender } = renderHook(useGridSelection, { initialProps: initial });
    const first = result.current;
    const onOpenFolder = vi.fn();
    rerender({ ...initial, onOpenFolder });
    expect(result.current).toBe(first);

    render(<button onClick={(event) => first(event, folder)}>Folder</button>);
    fireEvent.click(screen.getByRole("button"));
    expect(onOpenFolder).toHaveBeenCalledExactlyOnceWith(folder.entry.path);
    expect(initial.onOpenFolder).not.toHaveBeenCalled();
    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });

  it("uses the current preview position without replacing the tile callback", () => {
    const initial = props();
    const { result, rerender } = renderHook(useGridSelection, { initialProps: initial });
    const first = result.current;
    rerender({
      ...initial,
      previewing: clip.entry.path,
      previewReader: { current: () => 7_500 },
    });
    expect(result.current).toBe(first);

    render(<button onClick={(event) => first(event, clip)}>Clip</button>);
    fireEvent.click(screen.getByRole("button"));
    expect(useUIStore.getState().videoResume).toEqual({ path: clip.entry.path, timeMs: 7_500 });
    expect(useUIStore.getState().viewerPath).toBe(clip.entry.path);
    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });

  it("extends a range using the latest item order after a reorder", () => {
    const initial = props();
    const { result, rerender } = renderHook(useGridSelection, { initialProps: initial });
    const first = result.current;
    const reordered = [folder, clip];
    rerender({
      ...initial,
      items: reordered,
      indexByPath: new Map(reordered.map((item, index) => [item.entry.path, index])),
    });
    useUIStore.getState().toggleSelection(folder.entry.path);
    render(<button onClick={(event) => first(event, clip)}>Clip</button>);
    fireEvent.click(screen.getByRole("button"), { shiftKey: true });
    expect(useUIStore.getState().selectedPaths).toEqual(reordered.map((item) => item.entry.path));
    expect(useUIStore.getState().viewerPath).toBeNull();
  });
});
