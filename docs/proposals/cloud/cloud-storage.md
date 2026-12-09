# Proposal: cloud storage, starting with Dropbox

Status: **approved** (2026-12-09), task by task, starting with T1 (Dropbox sign-in). The
blueprint amendments in section 2 are applied. The open questions in section 10 take the proposed
defaults until the human decides otherwise; none of them blocks T1.

This proposal does not authorize M4 polish or a Windows/macOS release. The
[blueprint](../../../Kova_Implementation_Blueprint_v2.md), [agent guide](../../../AGENTS.md) and
[interaction contract](../../interaction.md) remain authoritative.

Work happens in a git worktree on a local branch that is never pushed, so other features can keep
landing on `main`. It merges into `main` once a task passes its gate.

## 1. Summary

Many people keep their photos in a cloud drive and not only on disk. Today Kova cannot see them.

**Cloud storage** lets the user connect a cloud account and browse its folders in Kova like local
folders: in the sidebar, as a grid with real thumbnails, and in the viewer. This is what we call
**mounting** here. It is not an operating-system mount: Kova talks to the provider's API itself
(section 4.1 explains why).

The first provider is **Dropbox**. Its API fits the job and it has no paid security assessment
(section 6). OneDrive, WebDAV/Nextcloud and Google Drive follow on the same design (section 7).

Sync and upload come later, as a separate proposal. The first release is **read-only**.

It stays folder-first: no import, no library, no copies the user has to manage. The cloud folder
is the library, the same way a local folder is.

## 2. Blueprint amendments needed

The blueprint says today:

| Where                       | Current text                                                  | Proposed change                                                                                                    |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| §0.1 agent rules            | "Do not add a backend, cloud service, account system…"        | Still no Kova backend or Kova account. Allow **connecting the user's own cloud storage accounts**, as in this proposal. |
| §1.5 principle 8            | "Offline by default. No network access is required for core functionality." | Unchanged. Local browsing never needs the network. Cloud folders need it, and only once the user connects an account. |
| §2.5 non-goals              | "Cloud sync or online accounts."                              | "Cloud **sync** (two-way, background upload). Browsing connected cloud storage is approved (`docs/proposals/cloud/`)." |
| Security list (~line 2200)  | "No network calls in core browsing." "No background upload."  | Add: "Network calls only for connected cloud accounts, only to that provider's API. Never upload in this release."  |

## 3. What the user sees

### Connecting an account

- **Settings → Accounts** lists the providers. Each one has a **Connect** button. Only Dropbox at
  first.
- **Connect** opens the user's **default browser** at Dropbox's sign-in page. Kova never sees the
  password. Kova shows "Waiting for Dropbox… Finish signing in in your browser" with a **Cancel**
  button.
- After the user allows access, the browser shows a plain Kova page: "Connected. You can close this
  tab." Kova comes back to the front and shows the account: name, email, **Disconnect**.
- If the user closes the browser tab or denies access, Kova shows "Dropbox wasn't connected" and
  returns to the Connect button. A timeout (5 minutes) ends a sign-in that was abandoned.
- **Disconnect** asks for confirmation, revokes the token at Dropbox, removes it from the system
  keyring and deletes this account's cached thumbnails and files. It never touches files in Dropbox.

### Browsing (T3 and later)

- The sidebar gets a **Cloud** section under the local places, with one entry per connected
  account ("Dropbox"). It opens the account's root folder.
- Cloud folders look and behave like local folders: grid, layouts, sorting, keyboard, viewer, info
  panel. Thumbnails come from the provider, so a folder fills quickly without downloading full files.
- Opening a photo in the viewer downloads it once to a size-limited cache, then shows it.
  Neighbours are preloaded as for local photos.
- Actions that change files are hidden or disabled on cloud items in this release: edit, rotate,
  save, trash, move, rename, paste. **Copy image**, **Open in Dropbox** (opens the web page) and **Download to…** are available.
- **Offline or signed out:** the Cloud entry stays, greyed, with "Offline" or "Reconnect Dropbox".
  Kova never shows an empty folder when the real cause is a network or sign-in problem.

### What does not change

- Local browsing, editing, saving and the Trash flow.
- Local browsing makes no network calls, connected account or not.
- No bytes over IPC. Cloud thumbnails and photos still reach the webview through `thumb://` and
  `media://`.
- Photo search does not index cloud folders in this release.

## 4. Architecture

### 4.1 Why not an operating-system mount

An OS mount (FUSE, rclone mount, gvfs) would let Kova treat Dropbox as ordinary paths. It was
rejected because:

- It needs a different, heavy component on each OS: FUSE on Linux, WinFsp on Windows, macFUSE or
  File Provider on macOS. Kova would have to install or require them.
- Every thumbnail would mean downloading the full photo. The provider's thumbnail API avoids that,
  and it is the difference between a folder of 2,000 photos filling in seconds or minutes.
- Errors from a mount look like disk errors. Kova could not tell "offline" from "file missing".

### 4.2 Layers

```text
React UI
  -> typed API wrappers (accounts, cloud listings)
  -> Tauri commands / events / thumb:// and media://
  -> crates/cloud (new, Tauri-independent): providers, auth, token store, remote cache
  -> gallery-core: listing model, sorting, thumbnails, decoding (shared with local)
  -> provider HTTPS API (Dropbox)
```

- **`crates/cloud`** owns everything that talks to a provider: the sign-in flow, tokens, API
  calls, retries and the remote cache. It depends on `gallery-core` for shared types and image
  work, and not the other way round, so `gallery-core` stays free of network code.
- **`src-tauri`** only adapts: commands to start and cancel sign-in, list accounts, disconnect,
  list a cloud folder; events for sign-in progress; protocol handlers routing cloud keys to
  `crates/cloud`.
- **React** never sees a token, a provider URL or a raw API response. It gets account summaries
  (provider, display name, email, state) and listings in the same shape as local ones.

### 4.3 Provider trait

Written so OneDrive, WebDAV and Google Drive fit without changes. Sketch, not a final contract:

```rust
pub trait CloudProvider: Send + Sync {
    fn kind(&self) -> ProviderKind;                          // Dropbox, OneDrive, WebDav, GoogleDrive
    fn account(&self) -> CloudResult<AccountInfo>;           // display name, email, account id
    fn list_folder(&self, folder: &RemoteId, cancel: &Cancel) -> CloudResult<RemoteListing>;
    fn thumbnail(&self, item: &RemoteItem, size: ThumbSize) -> CloudResult<Option<Vec<u8>>>;
    fn thumbnails(&self, items: &[RemoteItem], size: ThumbSize) -> CloudResult<Vec<ThumbResult>>;
    fn download(&self, item: &RemoteItem, to: &mut dyn Write, cancel: &Cancel) -> CloudResult<()>;
    fn changes_since(&self, cursor: &Cursor) -> CloudResult<Changes>;   // later, for refresh
}
```

`RemoteItem` carries the provider's stable id, its name, size, modified time and a **content
revision** (Dropbox `rev` / `content_hash`). Caches key on the revision, so a changed file never
shows a stale thumbnail.

Sign-in is separate from the provider (`AuthFlow`), because WebDAV uses a URL and app password,
not OAuth.

### 4.4 Locations: the main refactor (T2)

Kova assumes a folder is a `PathBuf` almost everywhere: the open folder, the sidebar selection,
listings, thumbnail keys, the viewer, the watcher. Cloud folders need a location that is either a
local path or a remote item:

```rust
pub enum Location {
    Local(PathBuf),
    Remote { account: AccountId, item: RemoteId },
}
```

T2 is a design task with its own gate. It decides how far `Location` reaches. The goal is that
local code paths keep their current types and tests, and cloud paths branch early (at the command
and protocol boundary), not inside every function. Local file operations (edit, save, trash,
watch) stay path-only and simply do not accept remote locations.

### 4.5 Thumbnails and the viewer

- `thumb://` keys gain a namespace: local keys stay as they are, cloud keys name
  `account + item id + revision + bucket`. The handler routes cloud keys to `crates/cloud`.
- Cloud thumbnails come from the Dropbox thumbnail API, batched (up to 25 per request), for the
  visible tiles first, as local thumbnails are. They are cached on disk under Kova's cache folder,
  per account, keyed by revision.
- The viewer downloads the full file into a **size-limited cache** (proposed 1 GB, LRU), then
  serves it through `media://` as a local file. Decoding, orientation and the info panel reuse the
  local code.
- Videos (later task): served by the local video server from the cache once downloaded, or by
  proxying Range requests. Decided in that task.

## 5. Sign-in and token safety

### 5.1 OAuth flow

Authorization code flow with **PKCE**, as Dropbox recommends for apps that cannot keep a secret.
The app ships only its public app key, with no secret.

1. Kova generates a PKCE verifier and challenge, and a random `state`.
2. It starts a one-shot HTTP listener on loopback (`127.0.0.1`) and opens the browser at
   Dropbox's authorize URL with `token_access_type=offline` (to get a refresh token).
3. Dropbox redirects to the listener with a code. Kova checks `state`, answers with the
   "Connected" page, closes the listener and exchanges the code for tokens over HTTPS.
4. It reads the account (name, email, id) and stores the refresh token.

The listener follows `video_server.rs`: loopback only, one request, closed right after, never
started except during a sign-in.

**Redirect port: open question for T1.** Dropbox matches redirect URIs exactly and, as far as we
found, does not accept a random port the way Google does. T1 tests the options in this order:

1. Register a few fixed loopback ports (for example `127.0.0.1:53682` and two fallbacks) and use
   the first free one.
2. A custom scheme (`kova://auth/dropbox`) through Tauri's deep-link plugin. Dropbox staff have
   said this works with PKCE, but on Linux it needs the installed `.desktop` file, so it does not
   work in `tauri:dev`.
3. As a last fallback, Dropbox's "no redirect" mode, where the user copies a code into Kova.

### 5.2 Token storage

- The **refresh token** goes into the system keyring with the `keyring` crate: Secret Service
  (GNOME Keyring, KWallet) on Linux, Credential Manager on Windows, Keychain on macOS.
- The **access token** (valid about 4 hours) lives in memory only, and is refreshed when it
  expires or the API says it is invalid.
- If no keyring is available (some minimal Linux setups), connecting fails with a clear message.
  Kova never writes tokens to a plain file.
- Tokens never cross IPC, never appear in logs, and never appear in error messages.
- Kova's settings file stores only non-secret account data: provider, account id, display name.

### 5.3 Scopes

Dropbox, full-Dropbox access type (not "App folder", which would only show a Kova folder):

- `account_info.read`: name and email for Settings.
- `files.metadata.read`: listing folders.
- `files.content.read`: thumbnails and downloads.

No write scope until a later proposal adds upload or file actions.

### 5.4 Network rules

- Only HTTPS, only to the provider's documented API hosts.
- No network calls unless at least one account is connected, and none for local folders.
- Rate limits (HTTP 429) are respected with the `Retry-After` the provider sends. Requests for the
  same folder are not sent in parallel (Dropbox rejects those).

## 6. Dropbox release requirements

Checked 2026-12-09 against Dropbox's developer guide and forum answers from Dropbox staff:

- A new app starts in **development** status: it works for the developer's account, and up to
  **500** users once "Enable additional users" is turned on.
- After **50** linked users, the app has **two weeks** to apply for **production** status. The
  review is free and done by Dropbox staff. There is no paid security assessment. Production
  status removes the user limit.
- If the deadline is missed, linking is frozen at the current count (up to 500).
- Only API v2 is allowed (Kova uses nothing else).

Before a public release we need: an app name and icon, a privacy policy, and a short description
of how Kova uses the data. These are the same things OneDrive and Google ask for.

## 7. Later providers

| Provider          | Sign-in                         | Approval for release                                          | Notes                                    |
| ----------------- | ------------------------------- | ------------------------------------------------------------- | ---------------------------------------- |
| OneDrive          | OAuth PKCE, Microsoft identity  | None needed. Free publisher verification removes a warning for work accounts. | Personal and work accounts differ.       |
| WebDAV, Nextcloud | Server URL and app password     | None                                                          | Nextcloud has a thumbnail endpoint.      |
| Google Drive      | OAuth PKCE, loopback, any port  | Free restricted-scope verification. A paid assessment applies only if data passes through a server, which Kova has none of. | 100 test users and 7-day sign-ins until verified. |

Not planned: iCloud (no public API usable on Linux), Proton Drive (no stable API), Mega
(client-side decryption needs a heavy SDK).

## 8. Tasks and gates

Built task by task. Each task stops at its gate for the human's review.

- **T1. Dropbox sign-in (gate).** `crates/cloud` with the auth flow, token store and account
  read. Settings → Accounts with Connect, Cancel and Disconnect. Answers the redirect-port
  question (§5.1) and checks the keyring on Ubuntu. No browsing. Gate: the human connects and
  disconnects a real Dropbox account in the native Linux window, and the token survives a restart.
- **T2. Locations design (gate).** A short design doc for `Location` (§4.4): which types, commands
  and protocol keys change, and how local paths are kept untouched. No code beyond a spike.
- **T3. Cloud listings and thumbnails.** The provider trait, Dropbox listing, batched thumbnails,
  the thumbnail cache, the sidebar Cloud section, offline and signed-out states.
- **T4. Viewer.** The download cache, `media://` routing, preloading, the info panel, Open in
  Dropbox, Download to…
- **T5. Measure and document.** A folder of 2,000 photos: time to first thumbnails and to a full
  grid. The platform checklist for Windows and macOS (keyring and browser launch).
- **Later, each its own approval:** OneDrive, WebDAV/Nextcloud, Google Drive, videos in cloud
  folders, a change feed for refresh, and sync/upload (a separate proposal).

## 9. Dependencies (each needs approval in its task)

- `keyring`: the system keyring on every OS.
- `ureq` with rustls: already used by `crates/search-model`, reused for HTTPS.
- `sha2` for the PKCE challenge. `base64` and `getrandom` are already in the workspace.
- Maybe `tauri-plugin-deep-link`, only if T1 picks the custom scheme.

No OAuth library is planned. The PKCE flow is small, and writing it ourselves keeps the network
code easy to read and audit.

## 10. Open questions for the human

1. **Blueprint amendment (§2):** is the wording right?
2. **Where accounts live:** Settings → Accounts, or also a "Connect cloud storage" entry in the
   sidebar's Cloud section when nothing is connected?
3. **Download cache size:** 1 GB by default, adjustable in Settings?
4. **Copy link:** should Kova create a Dropbox share link? That needs a write scope
   (`sharing.write`), so it is left out unless you want it.
5. **Developer app:** the Dropbox app is registered under your Dropbox developer account. Its app
   key is public and goes in the source. Is that fine, or should it come from a build variable?
