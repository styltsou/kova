import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FolderTile } from "@/features/grid/tiles/FolderTile";
import { THUMBNAIL_RETRY_DELAYS_MS } from "@/components/shared/media/use-thumbnail-retry";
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

function renderCard(tileSize = 300) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <FolderTile
          entry={{ path: "/pics/trip", name: "trip", imageCount: null }}
          tileSize={tileSize}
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

  it("keeps a visible card for a WebM video whose thumbnail is unavailable", async () => {
    vi.mocked(folderSummary).mockResolvedValue({
      photoCount: 0,
      videoCount: 1,
      folderCount: 0,
      previews: [{ ...photo("/pics/trip/clip.webm"), kind: "webm" }],
    });
    renderCard();
    await waitFor(() => expect(prints()).toHaveLength(1));

    // Visible before decoding or retry timers finish, and small even on a large folder card.
    const immediate = screen.getByText("No preview");
    expect(immediate).toHaveClass("text-[9px]");
    expect(immediate.previousElementSibling).toHaveAttribute("width", "16");
    expect(immediate.parentElement).toHaveClass("items-center", "justify-center", "inset-0");
    expect(immediate.parentElement?.parentElement).toHaveClass("opacity-100");

    failForGood(prints()[0]);

    await waitFor(() => expect(folderSummary).toHaveBeenCalledTimes(2));
    const placeholder = screen.getByText("No preview");
    expect(placeholder.parentElement?.parentElement).toHaveClass("opacity-100");
    expect(screen.getByText("1 video")).toBeInTheDocument();
    expect(prints()).toHaveLength(0);
  });

  it("centres the icon and caption in the whole print on small folder cards too", async () => {
    vi.mocked(folderSummary).mockResolvedValue({
      photoCount: 0,
      videoCount: 1,
      folderCount: 0,
      previews: [{ ...photo("/pics/trip/clip.webm"), kind: "webm" }],
    });
    renderCard(180);

    const placeholder = await screen.findByTestId("folder-video-placeholder");
    expect(placeholder.querySelector("svg")).toBeInTheDocument();
    expect(placeholder).toHaveClass("inset-0", "items-center", "justify-center");
    expect(screen.getByText("No preview")).toBeInTheDocument();
    expect(screen.getByText("1 video")).toBeInTheDocument();
  });

  it("replaces the immediate video fallback when its thumbnail loads", async () => {
    vi.mocked(folderSummary).mockResolvedValue({
      photoCount: 0,
      videoCount: 1,
      folderCount: 0,
      previews: [{ ...photo("/pics/trip/clip.webm"), kind: "webm" }],
    });
    renderCard();
    await waitFor(() => expect(prints()).toHaveLength(1));
    expect(screen.getByText("No preview")).toBeInTheDocument();
    expect(prints()[0]).toHaveClass("opacity-0");

    fireEvent.load(prints()[0]);

    expect(screen.queryByText("No preview")).not.toBeInTheDocument();
    expect(prints()[0]).toHaveClass("opacity-100");
    expect(folderSummary).toHaveBeenCalledTimes(1);
  });

  it("removes a failed video card when the refreshed summary no longer lists the file", async () => {
    vi.mocked(folderSummary)
      .mockResolvedValueOnce({
        photoCount: 0,
        videoCount: 1,
        folderCount: 0,
        previews: [{ ...photo("/pics/trip/gone.webm"), kind: "webm" }],
      })
      .mockResolvedValueOnce({ photoCount: 0, videoCount: 0, folderCount: 0, previews: [] });
    renderCard();
    await waitFor(() => expect(prints()).toHaveLength(1));

    failForGood(prints()[0]);

    expect(await screen.findByText("Empty")).toBeInTheDocument();
    expect(screen.queryByText("No preview")).not.toBeInTheDocument();
    expect(prints()).toHaveLength(0);
  });
});
