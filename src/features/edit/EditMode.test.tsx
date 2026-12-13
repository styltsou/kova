import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EditMode } from "@/features/edit/EditMode";
import { useEditStore } from "@/features/edit/edit-store";
import { useCropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { saveEditedPhoto } from "@/features/trash/actions/save";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry, SaveResult } from "@/types/gallery";

vi.mock("@/features/trash/actions/save", () => ({ saveEditedPhoto: vi.fn() }));

const entry: FileEntry = {
  path: "/fixtures/photo.jpg",
  name: "photo.jpg",
  modifiedAtMs: 123,
  size: 1,
  kind: "jpeg",
};

function Editor({ onExit }: { onExit: () => void }) {
  const geometry = useCropGeometry(entry.path, { width: 800, height: 600 }, null, {
    top: 0,
    bottom: 0,
  });
  return <EditMode path={entry.path} geometry={geometry} onExit={onExit} />;
}

function openEditor() {
  const onExit = vi.fn();
  const view = render(
    <TooltipProvider>
      <Editor onExit={onExit} />
    </TooltipProvider>,
  );
  return { ...view, onExit };
}

beforeEach(() => {
  vi.mocked(saveEditedPhoto).mockReset();
  useEditStore.getState().begin({ path: entry.path, modifiedAtMs: 123, width: 800, height: 600 });
});

describe("edit mode composition", () => {
  it("blocks duplicate saves and cancellation while a save is pending", async () => {
    const { onExit } = openEditor();
    let finish = (_result: SaveResult | null) => {};
    vi.mocked(saveEditedPhoto).mockImplementation(
      () =>
        new Promise<SaveResult | null>((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.keyDown(window, { key: "r" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save as copy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(saveEditedPhoto).toHaveBeenCalledExactlyOnceWith(
      entry.path,
      { quarterTurns: 1, mirrored: false, crop: null },
      "replace",
      123,
    );
    expect(onExit).not.toHaveBeenCalled();

    // A failed save keeps the preview and makes the controls available for retry.
    await act(async () => finish(null));
    expect(screen.getByLabelText("Output size")).toHaveTextContent("600 × 800 px");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it.each(["settingsOpen", "shortcutsOpen"] as const)(
    "leaves keyboard ownership to %s, then resumes editing",
    (dialog) => {
      const { onExit } = openEditor();
      act(() => useUIStore.setState({ [dialog]: true }));
      fireEvent.keyDown(window, { key: "r" });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.getByLabelText("Output size")).toHaveTextContent("800 × 600 px");
      expect(onExit).not.toHaveBeenCalled();
      act(() => useUIStore.setState({ [dialog]: false }));
      fireEvent.keyDown(window, { key: "r" });
      expect(screen.getByLabelText("Output size")).toHaveTextContent("600 × 800 px");
    },
  );

  it("removes its keyboard listener and drops the session after a real unmount", async () => {
    const { unmount, onExit } = openEditor();
    unmount();
    await act(async () => undefined);
    expect(useEditStore.getState().session).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onExit).not.toHaveBeenCalled();
    expect(saveEditedPhoto).not.toHaveBeenCalled();
  });
});
