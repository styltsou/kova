import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useFolderPreviewPaths } from "@/hooks/use-folder-summary";
import { folderSummary } from "@/lib/bindings";
import type { FileEntry, FolderSummary } from "@/types/gallery";

vi.mock("@/lib/bindings", () => ({ folderSummary: vi.fn() }));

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
