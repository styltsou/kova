import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { COPIED_MS, ColorSwatches } from "@/features/viewer/ColorSwatches";
import { mediaPalette } from "@/lib/bindings";
import type { FileEntry, PaletteColor } from "@/types/gallery";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  mediaPalette: vi.fn(),
}));

const photo: FileEntry = {
  path: "/photos/coast.jpg",
  name: "coast.jpg",
  size: 10,
  modifiedAtMs: 5,
  kind: "jpeg",
};

const color = (hex: string, salience: number): PaletteColor => ({
  hex,
  coverage: 0.1,
  salience,
  accent: false,
});

/** Eight colors, most salient first, as Rust returns them. */
const palette = [
  "#1d3b5a",
  "#e8d9c0",
  "#c0392b",
  "#ffffff",
  "#000000",
  "#2e7d32",
  "#888888",
  "#aa00aa",
].map((hex, index) => color(hex, 1 - index / 10));

function renderSwatches(entry: FileEntry = photo, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <dl>
          <ColorSwatches entry={entry} enabled={enabled} />
        </dl>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("ColorSwatches", () => {
  const writeText = vi.fn(async (_text: string) => undefined);

  beforeEach(() => {
    vi.mocked(mediaPalette).mockReset();
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the six most salient colors in order, as circles of one size", async () => {
    vi.mocked(mediaPalette).mockResolvedValue(palette);
    renderSwatches();
    const list = await screen.findByRole("list", { name: "Colors" });
    const buttons = within(list).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Copy #1d3b5a",
      "Copy #e8d9c0",
      "Copy #c0392b",
      "Copy #ffffff",
      "Copy #000000",
      "Copy #2e7d32",
    ]);
    for (const button of buttons) expect(button).toHaveClass("size-9", "rounded-full");
    expect(mediaPalette).toHaveBeenCalledWith("/photos/coast.jpg");
  });

  it("holds a placeholder while the colors are read", async () => {
    let resolve: (colors: PaletteColor[]) => void = () => {};
    vi.mocked(mediaPalette).mockReturnValue(new Promise((done) => (resolve = done)));
    renderSwatches();
    expect(screen.getByRole("status", { name: "Reading colors" })).toBeInTheDocument();
    resolve(palette);
    expect(await screen.findByRole("list", { name: "Colors" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Reading colors" })).not.toBeInTheDocument();
  });

  it("copies a swatch's hex on click and shows a check for a moment", async () => {
    vi.mocked(mediaPalette).mockResolvedValue(palette);
    renderSwatches();
    const swatch = await screen.findByRole("button", { name: "Copy #c0392b" });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(swatch);
    });
    expect(writeText).toHaveBeenCalledWith("#c0392b");
    const copiedSwatch = screen.getByRole("button", { name: "Copied #c0392b" });
    // The copy icon has cross-faded into a check.
    const [copyIcon, checkIcon] = copiedSwatch.querySelectorAll("svg");
    expect(copyIcon).toHaveClass("opacity-0");
    expect(checkIcon).toHaveClass("opacity-100");
    act(() => vi.advanceTimersByTime(COPIED_MS));
    const again = screen.getByRole("button", { name: "Copy #c0392b" });
    expect(again.querySelectorAll("svg")[1]).toHaveClass("opacity-0");
  });

  it("labels a video's colors as its thumbnail frame's", async () => {
    vi.mocked(mediaPalette).mockResolvedValue(palette.slice(0, 2));
    renderSwatches({ ...photo, path: "/clips/a.mp4", name: "a.mp4", kind: "mp4" });
    const list = await screen.findByRole("list", { name: "Colors (thumbnail frame)" });
    expect(within(list).getAllByRole("button")).toHaveLength(2);
  });

  it("shows nothing for a file without a palette", async () => {
    vi.mocked(mediaPalette).mockResolvedValue([]);
    const empty = renderSwatches();
    await waitFor(() => expect(empty.container.querySelector("dt")).toBeNull());
    expect(mediaPalette).toHaveBeenCalled();
    empty.unmount();

    vi.mocked(mediaPalette).mockRejectedValue({ code: "decodeFailed", message: "broken" });
    const failed = renderSwatches();
    await waitFor(() => expect(failed.container.querySelector("dt")).toBeNull());
  });

  it("asks for nothing while the info panel is closed", () => {
    renderSwatches(photo, false);
    expect(mediaPalette).not.toHaveBeenCalled();
  });
});
