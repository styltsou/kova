import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  cloudCancelConnect,
  cloudCheck,
  cloudConnect,
  cloudDisconnect,
  cloudStatus,
  errorMessage,
  isApiError,
} from "@/lib/bindings";
import { queryClient } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { useToastStore } from "@/features/trash/toast-store";
import type { CloudAccount, CloudProviderKind, CloudStatus } from "@/types/cloud";

export const CLOUD_STATUS_KEY = ["cloud-status"] as const;
const checkKey = (id: string) => ["cloud-check", id] as const;

const PROVIDER_NAMES: Record<CloudProviderKind, string> = { dropbox: "Dropbox" };

const smallButton = cn(
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium transition-colors hover:bg-foreground/[0.06]",
  "disabled:pointer-events-none disabled:opacity-50",
);

function refreshCloudStatus(): void {
  void queryClient.invalidateQueries({ queryKey: CLOUD_STATUS_KEY });
}

/** Settings → Cloud accounts (docs/proposals/cloud/cloud-storage.md §3). */
export function CloudSettings() {
  const statusQuery = useQuery<CloudStatus>({
    queryKey: CLOUD_STATUS_KEY,
    queryFn: cloudStatus,
    staleTime: 5_000,
    retry: false,
  });
  const [connecting, setConnecting] = useState<CloudProviderKind | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const status = statusQuery.data;
  if (statusQuery.isError) {
    return (
      <Section>
        <p className="text-xs text-muted-foreground">{errorMessage(statusQuery.error)}</p>
      </Section>
    );
  }
  if (!status) {
    return (
      <Section>
        <p className="text-xs text-muted-foreground">Loading…</p>
      </Section>
    );
  }

  const connect = async (provider: CloudProviderKind) => {
    setConnecting(provider);
    setConnectError(null);
    try {
      const account = await cloudConnect(provider);
      useToastStore.getState().show({
        kind: "info",
        message: `Connected to ${PROVIDER_NAMES[provider]} as ${account.displayName}`,
      });
      void queryClient.invalidateQueries({ queryKey: checkKey(account.id) });
    } catch (error) {
      if (!(isApiError(error) && error.code === "cancelled")) {
        setConnectError(errorMessage(error));
      }
    } finally {
      setConnecting(null);
      refreshCloudStatus();
    }
  };

  return (
    <Section>
      <div className="flex flex-col gap-3">
        {status.providers.map((provider) => {
          const name = PROVIDER_NAMES[provider.kind];
          const accounts = status.accounts.filter((account) => account.provider === provider.kind);
          const waiting = connecting === provider.kind;
          return (
            <div key={provider.kind}>
              {accounts.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  onReconnect={() => void connect(provider.kind)}
                  busy={connecting !== null}
                />
              ))}
              {accounts.length === 0 ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs">{name}</span>
                  {!provider.configured ? null : waiting ? (
                    <button
                      type="button"
                      className={smallButton}
                      onClick={() => void cloudCancelConnect()}
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={smallButton}
                      disabled={connecting !== null || status.signingIn}
                      onClick={() => void connect(provider.kind)}
                    >
                      Connect…
                    </button>
                  )}
                </div>
              ) : null}
              {waiting ? (
                <p role="status" className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                  Waiting for {name}… Finish signing in in your browser.
                </p>
              ) : accounts.length === 0 ? (
                <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                  {provider.configured
                    ? `Browse your ${name} photos in Kova. Kova only reads; it never changes your files.`
                    : `This build of Kova has no ${name} app key, so it can't connect.`}
                </p>
              ) : null}
              {connectError ? (
                <p role="alert" className="mt-1 text-[11px] leading-4 text-destructive">
                  {connectError}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

interface AccountRowProps {
  account: CloudAccount;
  busy: boolean;
  onReconnect: () => void;
}

function AccountRow({ account, busy, onReconnect }: AccountRowProps) {
  const [confirm, setConfirm] = useState(false);
  const name = PROVIDER_NAMES[account.provider];
  // Settings opening is the only time this reaches the provider: one token refresh.
  const check = useQuery<CloudAccount>({
    queryKey: checkKey(account.id),
    queryFn: () => cloudCheck(account.id),
    staleTime: 60_000,
    retry: false,
  });
  const signedOut = isApiError(check.error) && check.error.code === "signed_out";

  const disconnect = async () => {
    setConfirm(false);
    try {
      const outcome = await cloudDisconnect(account.id);
      useToastStore.getState().show({
        kind: "info",
        message: outcome.revoked
          ? `Disconnected from ${name}`
          : `Disconnected. ${name} couldn't be reached: remove Kova from your ${name} account's connected apps too.`,
      });
    } catch (error) {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    } finally {
      queryClient.removeQueries({ queryKey: checkKey(account.id) });
      refreshCloudStatus();
    }
  };

  const shown = check.data ?? account;
  const state = check.isPending
    ? "Checking…"
    : signedOut
      ? "Signed out: connect again to keep using it"
      : check.isError
        ? errorMessage(check.error)
        : "Connected";

  return (
    <div className="py-1">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-xs">
            {name}: {shown.displayName}
          </span>
          <span className="block truncate text-[11px] leading-4 text-muted-foreground">
            {shown.email}
          </span>
        </span>
        {confirm ? (
          <span className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              className={cn(smallButton, "border-destructive/40 text-destructive")}
              onClick={() => void disconnect()}
            >
              Disconnect
            </button>
            <button type="button" className={smallButton} onClick={() => setConfirm(false)}>
              Keep
            </button>
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-1.5">
            {signedOut ? (
              <button type="button" className={smallButton} disabled={busy} onClick={onReconnect}>
                Reconnect…
              </button>
            ) : null}
            <button type="button" className={smallButton} onClick={() => setConfirm(true)}>
              Disconnect…
            </button>
          </span>
        )}
      </div>
      <p
        role={check.isError ? "alert" : "status"}
        className={cn(
          "mt-0.5 text-[11px] leading-4",
          check.isError ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {state}
      </p>
      {confirm ? (
        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
          Kova signs out and forgets this account. Your files in {name} aren't touched.
        </p>
      ) : null}
    </div>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <div className="border-t border-border/60 p-4">
      <h3 className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground">
        Cloud accounts
      </h3>
      {children}
    </div>
  );
}
