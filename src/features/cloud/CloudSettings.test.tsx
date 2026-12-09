import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudSettings } from "@/features/cloud/CloudSettings";
import {
  cloudCancelConnect,
  cloudCheck,
  cloudConnect,
  cloudDisconnect,
  cloudStatus,
} from "@/lib/bindings";
import { queryClient } from "@/lib/query-client";
import type { CloudAccount, CloudStatus } from "@/types/cloud";

vi.mock("@/lib/bindings", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bindings")>()),
  cloudStatus: vi.fn(),
  cloudConnect: vi.fn(),
  cloudCancelConnect: vi.fn(),
  cloudCheck: vi.fn(),
  cloudDisconnect: vi.fn(),
}));

const ann: CloudAccount = {
  id: "dropbox:dbid:A",
  provider: "dropbox",
  displayName: "Ann",
  email: "ann@example.test",
};

function status(accounts: CloudAccount[], configured = true): CloudStatus {
  return { providers: [{ kind: "dropbox", configured }], accounts, signingIn: false };
}

function renderSettings() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CloudSettings />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient.clear();
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("CloudSettings", () => {
  it("connects through the browser and shows the account", async () => {
    let accounts: CloudAccount[] = [];
    vi.mocked(cloudStatus).mockImplementation(async () => status(accounts));
    let finish: (account: CloudAccount) => void = () => {};
    vi.mocked(cloudConnect).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = (account) => {
            accounts = [account];
            resolve(account);
          };
        }),
    );
    vi.mocked(cloudCheck).mockResolvedValue(ann);
    renderSettings();

    await userEvent.click(await screen.findByRole("button", { name: "Connect…" }));
    expect(cloudConnect).toHaveBeenCalledWith("dropbox");
    expect(screen.getByText(/Finish signing in in your browser/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cloudCancelConnect).toHaveBeenCalled();

    finish(ann);
    expect(await screen.findByText("Dropbox: Ann")).toBeInTheDocument();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });

  it("stays quiet when the user cancels, and shows other errors", async () => {
    vi.mocked(cloudStatus).mockResolvedValue(status([]));
    vi.mocked(cloudConnect).mockRejectedValueOnce({ code: "cancelled", message: "x" });
    renderSettings();
    await userEvent.click(await screen.findByRole("button", { name: "Connect…" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect…" })).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    vi.mocked(cloudConnect).mockRejectedValueOnce({
      code: "ports_busy",
      message: "Kova couldn't receive the sign-in.",
    });
    await userEvent.click(screen.getByRole("button", { name: "Connect…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't receive the sign-in");
  });

  it("offers no Connect button in a build without an app key", async () => {
    vi.mocked(cloudStatus).mockResolvedValue(status([], false));
    renderSettings();
    expect(await screen.findByText(/has no Dropbox app key/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect…" })).not.toBeInTheDocument();
  });

  it("offers Reconnect when the saved sign-in no longer works", async () => {
    vi.mocked(cloudStatus).mockResolvedValue(status([ann]));
    vi.mocked(cloudCheck).mockRejectedValue({ code: "signed_out", message: "expired" });
    renderSettings();
    expect(await screen.findByText(/Signed out/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconnect…" })).toBeInTheDocument();
  });

  it("disconnects only after confirmation", async () => {
    let accounts = [ann];
    vi.mocked(cloudStatus).mockImplementation(async () => status(accounts));
    vi.mocked(cloudCheck).mockResolvedValue(ann);
    vi.mocked(cloudDisconnect).mockImplementation(async () => {
      accounts = [];
      return { revoked: true };
    });
    renderSettings();

    await userEvent.click(await screen.findByRole("button", { name: "Disconnect…" }));
    expect(screen.getByText(/aren't touched/)).toBeInTheDocument();
    expect(cloudDisconnect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(cloudDisconnect).toHaveBeenCalledWith(ann.id);
    expect(await screen.findByRole("button", { name: "Connect…" })).toBeInTheDocument();
  });
});
