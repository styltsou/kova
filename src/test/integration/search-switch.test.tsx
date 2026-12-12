import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  searchAddFolder,
  searchCancelSwitch,
  searchInstallModel,
  searchStatus,
  searchUseModel,
} from "@/lib/bindings";
import { useInstallStore } from "@/features/search/use-search-status";
import type { SearchModel, SearchStatus } from "@/types/search";
import { searchData } from "@/test/app-data";
import { findHeading, renderApp } from "@/test/app-harness";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  const { bindingsMock } = await import("@/test/app-data");
  return { ...actual, ...bindingsMock() };
});

vi.mock("@/lib/tauri/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

const GEMMA: SearchModel = {
  id: "embeddinggemma2",
  name: "EmbeddingGemma 2",
  summary: "Best with screenshots and text in photos; indexing takes hours",
  sizeBytes: 541_781_770,
  license: "Apache-2.0",
  attribution: "Google",
  state: "absent",
  downloadedBytes: 0,
  role: "none",
  progress: null,
};

/** SigLIP 2 Base in use (indexed when `ready`), EmbeddingGemma 2 offered as `gemma`. */
function twoModels(ready: boolean, gemma: Partial<SearchModel> = {}): SearchStatus {
  const status: SearchStatus = searchData.status(ready);
  const g = { ...GEMMA, ...gemma };
  return {
    ...status,
    models: [status.model, g],
    activity: {
      ...status.activity,
      incomingModel: g.role === "incoming" ? g.id : null,
    },
  };
}

async function openModelSettings() {
  const user = renderApp();
  await findHeading("Pictures");
  await user.keyboard("{Control>},{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await user.click(within(dialog).getByRole("tab", { name: "AI Search" }));
  const models = await within(dialog).findByRole("list", { name: "Search models" });
  return { user, models };
}

describe("switching the AI Search model (model-switching-plan.md §1)", () => {
  beforeEach(() => {
    useInstallStore.setState({ progress: null, error: null, errorModel: null });
  });

  it("asks once before switching, then downloads the new model in the background", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => twoModels(true));
    const { user, models } = await openModelSettings();

    expect(within(models).getByText("EmbeddingGemma 2")).toBeInTheDocument();
    await user.click(within(models).getByRole("button", { name: "Use" }));
    expect(
      within(models).getByText(
        "Downloads 517 MB and indexes your photos again, which can take hours. SigLIP 2 Base keeps answering searches until it's done, then it's removed.",
      ),
    ).toBeInTheDocument();

    // Keep changes nothing.
    await user.click(within(models).getByRole("button", { name: "Keep" }));
    expect(searchUseModel).not.toHaveBeenCalled();

    await user.click(within(models).getByRole("button", { name: "Use" }));
    await user.click(within(models).getByRole("button", { name: "Switch" }));
    await waitFor(() => expect(searchUseModel).toHaveBeenCalledWith("embeddinggemma2"));
    await waitFor(() =>
      expect(searchInstallModel).toHaveBeenCalledWith("embeddinggemma2", expect.any(Function)),
    );
  });

  it("says a model with nothing indexed is replaced at once", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => ({
      ...twoModels(false),
      folders: [{ path: "/home/user/Pictures" }],
    }));
    const { user, models } = await openModelSettings();
    await user.click(within(models).getByRole("button", { name: "Use" }));
    expect(
      within(models).getByText(
        "Downloads 517 MB and uses it for AI Search instead of SigLIP 2 Base.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the incoming model's indexing and lets the switch be cancelled", async () => {
    vi.mocked(searchStatus).mockImplementation(async () =>
      twoModels(true, {
        role: "incoming",
        state: "installed",
        progress: { ready: 1_200, unusable: 0, total: 3_000 },
      }),
    );
    const { user, models } = await openModelSettings();

    expect(await within(models).findByText("Indexing 1,200 of 3,000 photos")).toBeInTheDocument();
    expect(within(models).getByRole("progressbar", { name: "EmbeddingGemma 2 indexing" }));
    // The model in use keeps answering and cannot be removed meanwhile; nothing else is offered.
    expect(
      within(models).queryByRole("button", { name: "Remove SigLIP 2 Base" }),
    ).not.toBeInTheDocument();
    expect(within(models).queryByRole("button", { name: "Use" })).not.toBeInTheDocument();

    await user.click(
      within(models).getByRole("button", { name: "Cancel switch to EmbeddingGemma 2" }),
    );
    expect(
      within(models).getByText(
        "Deletes EmbeddingGemma 2 and what it has indexed. SigLIP 2 Base stays in use.",
      ),
    ).toBeInTheDocument();
    await user.click(within(models).getByRole("button", { name: "Cancel switch" }));
    await waitFor(() => expect(searchCancelSwitch).toHaveBeenCalledTimes(1));
  });

  it("offers a resumable download when the incoming model is not downloaded", async () => {
    vi.mocked(searchStatus).mockImplementation(async () =>
      twoModels(true, { role: "incoming", state: "partial", downloadedBytes: 100_000_000 }),
    );
    const { user, models } = await openModelSettings();
    await user.click(await within(models).findByRole("button", { name: "Resume download" }));
    await waitFor(() =>
      expect(searchInstallModel).toHaveBeenCalledWith("embeddinggemma2", expect.any(Function)),
    );
  });

  it("names the new model in the title bar while preparing photos for it", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => {
      const status = twoModels(true, {
        role: "incoming",
        state: "installed",
        progress: { ready: 1_200, unusable: 0, total: 3_000 },
      });
      return {
        ...status,
        activity: {
          ...status.activity,
          progress: {
            stage: "embedding",
            model: GEMMA.id,
            modelName: GEMMA.name,
            ready: 1_200,
            total: 3_000,
          },
        },
      };
    });
    renderApp();
    await findHeading("Pictures");
    expect(
      await screen.findByText("Preparing photos for EmbeddingGemma 2: 1,200 of 3,000"),
    ).toBeInTheDocument();
  });

  it("lets setup choose the model, SigLIP 2 Base pre-selected", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => twoModels(false));
    const user = renderApp();
    await findHeading("Pictures");
    // The field opens without AI Search; words offer the setup dialog there.
    await user.click(screen.getByRole("button", { name: "Find photos" }));
    await user.type(await screen.findByRole("searchbox", { name: "Search photos" }), "beach");
    await user.click(await screen.findByRole("button", { name: "Set up AI Search" }));
    const dialog = await screen.findByRole("dialog", { name: "Set up AI Search" });
    const choice = await within(dialog).findByRole("radiogroup", { name: "Search model" });
    expect(within(choice).getByRole("radio", { name: /SigLIP 2 Base/ })).toBeChecked();
    expect(within(choice).getByText(GEMMA.summary)).toBeInTheDocument();

    await user.click(within(choice).getByRole("radio", { name: /EmbeddingGemma 2/ }));
    await user.click(within(dialog).getByRole("button", { name: /Download 517 MB and set up/ }));

    await waitFor(() => expect(searchAddFolder).toHaveBeenCalled());
    expect(searchUseModel).toHaveBeenCalledWith("embeddinggemma2");
    await waitFor(() =>
      expect(searchInstallModel).toHaveBeenCalledWith("embeddinggemma2", expect.any(Function)),
    );
  });

  it("does not switch when setup keeps the default model", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => twoModels(false));
    const user = renderApp();
    await findHeading("Pictures");
    // The field opens without AI Search; words offer the setup dialog there.
    await user.click(screen.getByRole("button", { name: "Find photos" }));
    await user.type(await screen.findByRole("searchbox", { name: "Search photos" }), "beach");
    await user.click(await screen.findByRole("button", { name: "Set up AI Search" }));
    const dialog = await screen.findByRole("dialog", { name: "Set up AI Search" });
    await within(dialog).findByRole("radiogroup", { name: "Search model" });
    await user.click(within(dialog).getByRole("button", { name: /Download 393 MB and set up/ }));
    await waitFor(() =>
      expect(searchInstallModel).toHaveBeenCalledWith("siglip2-base-224", expect.any(Function)),
    );
    expect(searchUseModel).not.toHaveBeenCalled();
  });
});
