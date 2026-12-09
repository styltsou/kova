import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FolderTile } from "@/features/grid/FolderTile";
import { THUMBNAIL_RETRY_DELAYS_MS } from "@/features/grid/ImageTile";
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

function summary(...paths: string[]): FolderSummary {
  return { photoCount: 0, videoCount: 0, folderCount: 2, previews: paths.map(photo) };
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <FolderTile
          entry={{ path: "/pics/trip", name: "trip", imageCount: null }}
          tileSize={180}
          index={0}
          selected={false}
          selectionMode={false}
          focused={false}
          onClick={() => undefined}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const card = () => screen.getByRole("button", { name: "Folder trip" });
const prints = () => Array.from(card().querySelectorAll("img"));

/** Fail a print's thumbnail through every retry, as a missing file does. */
function failForGood(img: HTMLImageElement) {
  vi.useFakeTimers();
  for (const delay of THUMBNAIL_RETRY_DELAYS_MS) {
    fireEvent.error(img);
    act(() => vi.advanceTimersByTime(delay));
    img = prints().find((candidate) => candidate.src.includes("retry")) ?? img;
  }
  fireEvent.error(prints().find((candidate) => candidate.src.includes("retry")) ?? img);
  vi.useRealTimers();
}

describe("FolderTile counts", () => {
  afterEach(() => {
    vi.mocked(folderSummary).mockReset();
  });

  it("shows photos, videos and folders apart, each only when non-zero", async () => {
    vi.mocked(folderSummary).mockResolvedValue({
      photoCount: 2,
      videoCount: 1,
      folderCount: 3,
      previews: [],
    });
    renderCard();

    expect(await screen.findByText("2 photos")).toBeInTheDocument();
    expect(screen.getByText("1 video")).toBeInTheDocument();
    expect(screen.getByText("3 folders")).toBeInTheDocument();
  });

  it("says Empty only when nothing is in the folder", async () => {
    vi.mocked(folderSummary).mockResolvedValue({
      photoCount: 0,
      videoCount: 1,
      folderCount: 0,
      previews: [],
    });
    renderCard();

    expect(await screen.findByText("1 video")).toBeInTheDocument();
    expect(screen.queryByText("Empty")).not.toBeInTheDocument();
  });
});

describe("FolderTile previews", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(folderSummary).mockReset();
  });

  it("asks for its summary again when a preview's file has gone, so the next photo shows", async () => {
    vi.mocked(folderSummary)
      .mockResolvedValueOnce(summary("/pics/trip/a/gone.jpg", "/pics/trip/a/kept.jpg"))
      .mockResolvedValueOnce(summary("/pics/trip/a/kept.jpg", "/pics/trip/b/next.jpg"));
    renderCard();
    await waitFor(() => expect(card()).toHaveAttribute("data-folder-previews", "2"));

    failForGood(prints()[0]);

    await waitFor(() => expect(folderSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(prints()).toHaveLength(2));
  });

  it("asks only once for a file that exists but cannot be shown", async () => {
    vi.mocked(folderSummary).mockResolvedValue(summary("/pics/trip/a/broken.jpg"));
    renderCard();
    await waitFor(() => expect(card()).toHaveAttribute("data-folder-previews", "1"));

    failForGood(prints()[0]);
    await waitFor(() => expect(folderSummary).toHaveBeenCalledTimes(2));

    // The refetch lists the same file; it stays left out, with no further requests.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(folderSummary).toHaveBeenCalledTimes(2);
    expect(prints()).toHaveLength(0);
  });
});
