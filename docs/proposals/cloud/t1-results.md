# T1 results: Dropbox sign-in

Built 2026-12-09 in the `cloud` worktree. **Waiting at the T1 gate**: the human connects and
disconnects a real Dropbox account in the native Linux window. No browsing work starts before that.

## What was built

- **`crates/cloud`** (new, Tauri-independent):
  - `pkce.rs`: verifier, S256 challenge (checked against the RFC 7636 example), random `state`.
  - `loopback.rs`: the one-shot listener on `127.0.0.1`. Binds the first free port of
    47811, 47812, 47813, ignores stray requests (favicon), checks `state`, answers the browser with
    a self-contained "Connected / Not connected" page, stops on success, cancel or after 5 minutes.
  - `dropbox.rs`: authorize URL (PKCE, `token_access_type=offline`, read-only scopes), code
    exchange, refresh, current account, revoke. HTTPS only, no redirects, 30 s limit per request.
  - `secrets.rs`: refresh tokens in the system keyring (`keyring` 4.2: Secret Service on Linux,
    Credential Manager on Windows, Keychain on macOS). No plain-file fallback.
  - `accounts.rs`: `<config>/kova/cloud/accounts.json`, non-secret data only, atomic writes.
  - `service.rs`: connect, access tokens cached in memory and refreshed 5 minutes before expiry,
    check, disconnect (revokes when Dropbox is reachable, forgets either way and says which).
- **`src-tauri`**: `cloud.rs` (state, one sign-in at a time), `commands/cloud.rs`
  (`cloud_status`, `cloud_connect`, `cloud_cancel_connect`, `cloud_check`, `cloud_disconnect`),
  `dto/cloud.rs`. The browser is opened from Rust; no new capability is needed.
- **UI**: Settings → **Cloud accounts**: Connect…, "Waiting for Dropbox…" with Cancel, the account
  with its state (Checking…, Connected, Signed out with Reconnect…), and Disconnect… with
  confirmation.

## Decisions

- **Redirect:** fixed loopback ports (§5.1, option 1). The deep-link and copy-the-code fallbacks
  were not needed in code. If all three ports are taken the user sees a clear error.
- **App key:** read at run time from `KOVA_DROPBOX_APP_KEY`, else at build time from the same
  variable, which `scripts/with-env.sh` loads from the git-ignored `.env` for `tauri:dev`,
  `tauri:build` and `install:local`. Release builds will get it from CI's secret store. Cargo
  rebuilds when the key changes (`option_env!` tracking). Reading `.env` in `build.rs` was tried
  and dropped: Cargo treats a missing `.env` as changed and rebuilt the app on every build. Without one, Settings explains the build can't connect and shows no Connect button.
  The key is public by design (PKCE, no secret).
- **When Kova talks to Dropbox:** only on Connect, Disconnect, and one token refresh plus account
  read when Settings opens with an account connected. Nothing at startup.
- **One Dropbox account** is shown with a Connect button only while none is connected. Several
  accounts work in the backend (ids are per account) but have no UI yet.

## Checks run

- `cargo test -p cloud`: 26 passed. Includes a real loopback round trip, cancel and timeout, the
  next port when one is busy, and the whole connect → restart → check → disconnect flow against a
  fake provider.
- `cargo test -p cloud -- --ignored system_keyring`: passed against GNOME Keyring on Ubuntu.
- Workspace: `bun run typecheck`, `bun run lint`, `bun run test` (449 passed, 5 new),
  `bun run build`, `cargo fmt --check`, `cargo clippy … -D warnings`, `cargo test --workspace`:
  all passed. One existing photo-search timing test
  (`t5_tests::queries_are_answered_while_paused_or_while_a_pass_runs`) failed once under full
  parallel load and passed on five reruns and the next full run; it is unrelated to this task.

**Not verified:** no request has reached the real Dropbox API yet. That needs a Dropbox app, and
is the gate.

## Setting up the Dropbox app (for the gate)

1. At <https://www.dropbox.com/developers/apps>, **Create app** → Scoped access → **Full Dropbox**.
2. **Permissions** tab: tick `account_info.read`, `files.metadata.read`, `files.content.read`.
   Submit.
3. **Settings** tab, OAuth 2 → Redirect URIs: add all three:
   - `http://127.0.0.1:47811/dropbox`
   - `http://127.0.0.1:47812/dropbox`
   - `http://127.0.0.1:47813/dropbox`
4. Same tab: "Allow public clients (Implicit Grant & PKCE)": **Allow**.
5. Copy the **App key** (not the secret) into `.env` at the repository root (copy
   `.env.example`; `.env` is git-ignored): `KOVA_DROPBOX_APP_KEY=<app key>`.
6. `bun run tauri:dev` to try it, or `bun run install:local` to install it with the key built in.
   Both load `.env` through `scripts/with-env.sh`; plain `cargo build` does not.

## Gate checklist

- [ ] Settings → Cloud accounts → Connect… opens the browser; after allowing, the tab says
      "Connected" and Kova shows the name and email.
- [ ] Cancel while waiting returns to Connect… without an error.
- [ ] Denying access in the browser shows "Access wasn't allowed."
- [ ] Quit and restart Kova: Settings shows the account as Connected (refresh token from the
      keyring). Seahorse ("Passwords and Keys") lists a "Kova" entry.
- [ ] Disconnect… → Disconnect: the account disappears, the keyring entry is gone, and Kova no
      longer appears in Dropbox → Settings → Connected apps.
- [ ] Removing Kova in Dropbox's Connected apps, then opening Settings: "Signed out" with
      Reconnect….

## Platform notes

- Linux needs a running Secret Service (GNOME Keyring or KWallet). Without one, Connect fails with
  "The system keyring isn't available".
- Windows and macOS: the same keyring crate covers Credential Manager and Keychain; browser launch
  goes through the opener plugin. Neither was tried; add to the platform checklist.
