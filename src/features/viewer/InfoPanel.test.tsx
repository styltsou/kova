import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TreeEntry } from "@/features/tree/tree-store";
import { InfoPanel } from "@/features/viewer/InfoPanel";
import { photoPalette } from "@/lib/bindings";
import { formatDateTime } from "@/lib/format";
import type { FileEntry } from "@/types/gallery";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  photoPalette: vi.fn(async () => [{ hex: "#336699", coverage: 1, salience: 1, accent: false }]),
}));

const photo: FileEntry = {
  path: "/home/user/Pictures/2024/Japan/kyoto.jpg",
  name: "kyoto.jpg",
  size: 2048,
  modifiedAtMs: Date.UTC(2026, 11, 12, 10, 20),
  kind: "jpeg",
};

function renderPanel(entry: FileEntry, label = "Image info") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <InfoPanel
          onBackToGrid={() => {}}
          open
          entry={entry}
          meta={undefined}
          details={undefined}
          copied={false}
          onCopyPath={() => {}}
          copyIcon={null}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return screen.getByLabelText(label, { selector: "aside" });
}

describe("InfoPanel", () => {
  beforeEach(() => vi.mocked(photoPalette).mockClear());

  it("has no Folder row in a folder: the breadcrumb and the path already say it", () => {
    const panel = renderPanel(photo);
    expect(within(panel).queryByText("Folder")).not.toBeInTheDocument();
    expect(within(panel).getByText(photo.path)).toBeInTheDocument();
  });

  it("keeps the Folder row in All photos, where it opens the photo's folder", () => {
    const inAllPhotos: TreeEntry = { ...photo, folder: "2024/Japan" };
    const panel = renderPanel(inAllPhotos);
    expect(within(panel).getByText("Folder")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "2024 › Japan" })).toBeInTheDocument();
  });

  it("puts Modified in a footer after the colors, not among the details", async () => {
    const panel = renderPanel(photo);
    const colors = await within(panel).findByRole("list", { name: "Colors" });
    const footer = within(panel).getByRole("contentinfo");
    expect(footer).toHaveTextContent(`Modified ${formatDateTime(photo.modifiedAtMs)}`);
    expect(within(panel).queryByText("Modified", { selector: "dt" })).not.toBeInTheDocument();
    // An icon stands for the word: it is read by screen readers, not shown.
    expect(within(footer).getByText("Modified", { exact: false })).toHaveClass("sr-only");
    // The footer follows everything else, the colors last among the details.
    expect(colors.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.lastElementChild).toBe(footer);
  });

  it("has no colors for a video, and asks for none", () => {
    const clip: FileEntry = { ...photo, path: "/clips/a.mp4", name: "a.mp4", kind: "mp4" };
    const panel = renderPanel(clip, "Video info");
    expect(within(panel).getByText(clip.path)).toBeInTheDocument();
    expect(within(panel).queryByText("Colors")).not.toBeInTheDocument();
    expect(photoPalette).not.toHaveBeenCalled();
  });
});
