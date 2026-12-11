import { useState } from "react";
import { Cloud } from "lucide-react";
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
import { queryClient } from "@/lib/query/query-client";
import { cn } from "@/lib/utils";
import {
  SettingsGroup,
  settingsButton,
  settingsDangerButton,
  settingsError,
  settingsHint,
} from "@/components/shared/settings/settings-ui";
import { useToastStore } from "@/features/trash/toast-store";
import type { CloudAccount, CloudProviderKind, CloudStatus } from "@/types/cloud";

export const CLOUD_STATUS_KEY = ["cloud-status"] as const;
const checkKey = (id: string) => ["cloud-check", id] as const;

const PROVIDER_NAMES: Record<CloudProviderKind, string> = { dropbox: "Dropbox" };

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
    return <p className={settingsHint}>{errorMessage(statusQuery.error)}</p>;
  }
  if (!status) {
    return <p className={settingsHint}>Loading…</p>;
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
    <div className="flex flex-col gap-6">
      {status.providers.map((provider) => {
        const name = PROVIDER_NAMES[provider.kind];
        const accounts = status.accounts.filter((account) => account.provider === provider.kind);
        const waiting = connecting === provider.kind;
        return (
          <SettingsGroup
            key={provider.kind}
            title={name}
            description="Kova only reads from your cloud storage. It never changes your files."
          >
            {accounts.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                onReconnect={() => void connect(provider.kind)}
                busy={connecting !== null}
              />
            ))}
            {accounts.length === 0 ? (
              <div className="flex items-center gap-3.5 px-5 py-4">
                <ProviderIcon />
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-6">Not connected</div>
                  {waiting ? (
                    <p role="status" className={settingsHint}>
                      Waiting for {name}… Finish signing in in your browser.
                    </p>
                  ) : (
                    <p className={settingsHint}>
                      {provider.configured
                        ? `Browse your ${name} photos in Kova.`
                        : `This build of Kova has no ${name} app key, so it can't connect.`}
                    </p>
                  )}
                  {connectError ? (
                    <p role="alert" className={cn(settingsError, "mt-1")}>
                      {connectError}
                    </p>
                  ) : null}
                </div>
                {!provider.configured ? null : waiting ? (
                  <button
                    type="button"
                    className={settingsButton}
                    onClick={() => void cloudCancelConnect()}
                  >
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    className={settingsButton}
                    disabled={connecting !== null || status.signingIn}
                    onClick={() => void connect(provider.kind)}
                  >
                    Connect…
                  </button>
                )}
              </div>
            ) : connectError ? (
              <p role="alert" className={cn(settingsError, "px-5 py-4")}>
                {connectError}
              </p>
            ) : null}
          </SettingsGroup>
        );
      })}
    </div>
  );
}

function ProviderIcon() {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-muted-foreground">
      <Cloud aria-hidden="true" className="size-5" />
    </span>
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
    <div className="flex items-start gap-3.5 px-5 py-4">
      <ProviderIcon />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-6 font-medium">{shown.displayName}</div>
        <div className={cn(settingsHint, "truncate")}>{shown.email}</div>
        <p
          role={check.isError ? "alert" : "status"}
          className={cn("mt-1", check.isError ? settingsError : settingsHint)}
        >
          {state}
        </p>
        {confirm ? (
          <p className={cn(settingsHint, "mt-1")}>
            Kova signs out and forgets this account. Your files in {name} aren't touched.
          </p>
        ) : null}
      </div>
      {confirm ? (
        <span className="flex shrink-0 items-center gap-2">
          <button type="button" className={settingsDangerButton} onClick={() => void disconnect()}>
            Disconnect
          </button>
          <button type="button" className={settingsButton} onClick={() => setConfirm(false)}>
            Keep
          </button>
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-2">
          {signedOut ? (
            <button type="button" className={settingsButton} disabled={busy} onClick={onReconnect}>
              Reconnect…
            </button>
          ) : null}
          <button type="button" className={settingsButton} onClick={() => setConfirm(true)}>
            Disconnect…
          </button>
        </span>
      )}
    </div>
  );
}
