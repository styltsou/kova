import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useFolderPreviewPaths, useVisibleFolderItems } from "@/features/folders/use-folder-summary";
import type { GalleryItem } from "@/features/grid/items";
import { folderHasMedia, folderSummary } from "@/lib/bindings";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";
import type { FileEntry, FolderSummary } from "@/types/gallery";

vi.mock("@/lib/bindings", () => ({ folderSummary: vi.fn(), folderHasMedia: vi.fn() }));

function photo(path: string): FileEntry {
  return {
    path,
    name: path.slice(path.lastIndexOf("/") + 1),
    size: 1,
    modifiedAtMs: 1,
    kind: "jpeg",
  };
}

const summaries: Record<string, FolderSummary> = {
  "/a": {
    photoCount: 2,
    videoCount: 0,
    folderCount: 0,
    previews: [photo("/a/1.jpg"), photo("/a/2.jpg")],
  },
  "/b": { photoCount: 0, videoCount: 0, folderCount: 3, previews: [] },
  "/c": { photoCount: 1, videoCount: 0, folderCount: 0, previews: [photo("/c/x.jpg")] },
};

describe("useFolderPreviewPaths", () => {
  it("collects the preview files of the given folders, once each summary loads", async () => {
    vi.mocked(folderSummary).mockImplementation(async (path) => {
      const summary = summaries[path];
      if (!summary) throw { code: "notFound", message: "gone" };
      return summary;
    });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useFolderPreviewPaths(["/a", "/b", "/c", "/gone"]), {
      wrapper,
    });

    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current).toEqual(["/a/1.jpg", "/a/2.jpg", "/c/x.jpg"]));
  });
});

describe("empty folder visibility", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    vi.mocked(folderSummary).mockReset();
    vi.mocked(folderHasMedia).mockReset();
  });

  it("uses recursive presence, keeps unknown or failed checks, and excludes hidden entries", async () => {
    let finishLoading: ((presence: boolean | null) => void) | undefined;
    vi.mocked(folderHasMedia).mockImplementation(async (path, showHidden) => {
      if (path === "/gone") throw { code: "permissionDenied", message: "unreadable" };
      if (path === "/loading") {
        return new Promise<boolean | null>((resolve) => {
          finishLoading = resolve;
        });
      }
      if (path === "/unknown") return null;
      if (path === "/blank") return showHidden;
      return path === "/a" || path === "/video";
    });
    // `/b` holds only empty descendants; `/video` has media several levels below it.
    const items: GalleryItem[] = [
      "/a",
      "/b",
      "/video",
      "/blank",
      "/gone",
      "/unknown",
      "/loading",
    ].map((path) => ({ kind: "folder", entry: { path, name: path.slice(1), imageCount: null } }));
    items.push({ kind: "image", entry: photo("/image.jpg") });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useVisibleFolderItems(items), { wrapper });
    expect(result.current).toEqual(items);
    expect(folderHasMedia).not.toHaveBeenCalled();

    act(() => useUIStore.getState().setShowEmptyFolders(false));
    await waitFor(() =>
      expect(result.current.map((item) => item.entry.path)).toEqual([
        "/a",
        "/video",
        "/gone",
        "/unknown",
        "/loading",
        "/image.jpg",
      ]),
    );
    act(() => finishLoading?.(false));
    await waitFor(() =>
      expect(result.current.some((item) => item.entry.path === "/loading")).toBe(false),
    );

    expect(folderHasMedia).toHaveBeenCalledWith("/blank", false);
    expect(folderSummary).not.toHaveBeenCalled();

    act(() => useUIStore.getState().setShowEmptyFolders(true));
    expect(result.current).toEqual(items);
    client.clear();
  });

  it("shows a formerly empty tree after file actions invalidate the folder checks", async () => {
    useUIStore.getState().setShowEmptyFolders(false);
    let containsMedia = false;
    vi.mocked(folderHasMedia).mockImplementation(async () => containsMedia);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const items: GalleryItem[] = [
      { kind: "folder", entry: { path: "/tree", name: "tree", imageCount: null } },
    ];
    const { result } = renderHook(() => useVisibleFolderItems(items), { wrapper });
    await waitFor(() => expect(result.current).toEqual([]));
    containsMedia = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["folder-summary"] });
    });
    await waitFor(() => expect(result.current).toEqual(items));
    client.clear();
  });
});
