import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ApiError,
  ExifDetails,
  FolderListing,
  FolderActionResult,
  FlattenPlan,
  FolderSummary,
  ImageMeta,
  LaunchTarget,
  OpenTreeResult,
  PaletteColor,
  TreeMessage,
  EditPayload,
  RotateOutcome,
  SaveMode,
  SaveResult,
  CopyOutcome,
  MoveOutcome,
  TrashOutcome,
  UndoOutcome,
  SortKey,
  SortDirection,
  SpecialDirs,
} from "@/types/gallery";
import type {
  AddFolderOutcome,
  InstallProgress,
  SearchActivity,
  SearchModelChanged,
  SearchResults,
  ColorResults,
  NameResults,
  SearchStatus,
  UseModelOutcome,
} from "@/types/search";
import type { AppIconStatus, AppIconVariant } from "@/types/app-icon";
import type {
  CloudAccount,
  CloudProviderKind,
  CloudStatus,
  DisconnectOutcome,
} from "@/types/cloud";

export function specialDirs(): Promise<SpecialDirs> {
  return invoke<SpecialDirs>("special_dirs");
}

/** Show photos, videos or folders in the system file manager, selected. */
export function reveal(...paths: string[]): Promise<void> {
  return invoke("reveal", { paths });
}

/** Open a photo or video in the system's default application. */
export function openDefault(path: string): Promise<void> {
  return invoke("open_default", { path });
}

/**
 * The private video server's base URL, `http://127.0.0.1:{port}/{token}`. The server starts on
 * first use and stops when idle, so use `videoBaseUrl()` from `@/lib/media/video-server`, which caches
 * this and re-asks after a failure.
 */
export function videoBaseUrl(): Promise<string> {
  return invoke<string>("video_base_url");
}

export function launchTarget(): Promise<LaunchTarget | null> {
  return invoke<LaunchTarget | null>("launch_target");
}

export function listFolder(
  path: string,
  sort: { key: SortKey; direction: SortDirection },
  includeHidden: boolean,
): Promise<FolderListing> {
  return invoke<FolderListing>("list_folder", { path, sort, includeHidden });
}

export function folderSummary(path: string, includeHidden: boolean): Promise<FolderSummary> {
  return invoke<FolderSummary>("folder_summary", { path, includeHidden });
}

/** Recursive presence, or null when the tree could not be completely checked. */
export function folderHasMedia(path: string, includeHidden: boolean): Promise<boolean | null> {
  return invoke<boolean | null>("folder_has_media", { path, includeHidden });
}

/** With `quiet`, Rust emits no `metadata-progress` (used for on-screen tiles). */
export function loadMetadata(paths: string[], quiet?: boolean): Promise<ImageMeta[]> {
  return invoke<ImageMeta[]>("load_metadata", quiet ? { paths, quiet } : { paths });
}

export function openTree(
  path: string,
  sort: { key: SortKey; direction: SortDirection },
  groupByFolder: boolean,
  includeHidden: boolean,
  onMessage: (message: TreeMessage) => void,
): Promise<OpenTreeResult> {
  const onEvent = new Channel<TreeMessage>();
  onEvent.onmessage = onMessage;
  return invoke<OpenTreeResult>("open_tree", {
    path,
    sort,
    groupByFolder,
    includeHidden,
    onEvent,
  });
}

export function setTreeSort(
  session: number,
  sort: { key: SortKey; direction: SortDirection },
  groupByFolder: boolean,
): Promise<void> {
  return invoke("set_tree_sort", { session, sort, groupByFolder });
}

export function closeTree(session: number): Promise<void> {
  return invoke("close_tree", { session });
}

export function imageDetails(path: string): Promise<ExifDetails> {
  return invoke<ExifDetails>("image_details", { path });
}

/** A photo's or video's color palette, computed in Rust from its 512 px thumbnail and cached. */
export function mediaPalette(path: string): Promise<PaletteColor[]> {
  return invoke<PaletteColor[]>("media_palette", { path });
}

export function trashImages(paths: string[]): Promise<TrashOutcome> {
  return invoke<TrashOutcome>("trash_images", { paths });
}

export function moveFiles(paths: string[], folder: string): Promise<MoveOutcome> {
  return invoke<MoveOutcome>("move_files", { paths, folder });
}

/** The photos and videos on the clipboard as files, in order. */
export function clipboardMedia(): Promise<string[]> {
  return invoke<string[]>("clipboard_media");
}

/** Paste the clipboard's photos and videos into `folder`; never overwrites. */
export function pasteFiles(folder: string): Promise<CopyOutcome> {
  return invoke<CopyOutcome>("paste_files", { folder });
}

/** Copy photos and videos into `folder`; into their own folder, that duplicates them. */
export function copyFiles(paths: string[], folder: string): Promise<CopyOutcome> {
  return invoke<CopyOutcome>("copy_files", { paths, folder });
}

export function createFolder(path: string, name: string): Promise<FolderActionResult> {
  return invoke("create_folder", { path, name });
}

export function renameFolder(path: string, name: string): Promise<FolderActionResult> {
  return invoke("rename_folder", { path, name });
}

export function renameMedia(path: string, name: string): Promise<FolderActionResult> {
  return invoke("rename_media", { path, name });
}

/** Put photos and videos on the clipboard as files, so they paste into a file manager. */
export function copyMediaFiles(paths: string[]): Promise<void> {
  return invoke("copy_media_files", { paths });
}

export function planFlattenFolder(path: string): Promise<FlattenPlan> {
  return invoke("plan_flatten_folder", { path });
}

export function flattenFolder(path: string): Promise<FolderActionResult> {
  return invoke("flatten_folder", { path });
}

export function trashFolder(path: string): Promise<FolderActionResult> {
  return invoke("trash_folder", { path });
}

export function undoFileActions(tokens: string[]): Promise<UndoOutcome> {
  return invoke<UndoOutcome>("undo_file_actions", { tokens });
}

export function saveEdit(
  path: string,
  edit: EditPayload,
  mode: SaveMode,
  expectedModifiedMs: number | null,
): Promise<SaveResult> {
  return invoke<SaveResult>("save_edit", { path, edit, mode, expectedModifiedMs });
}

export function rotateImages(paths: string[], clockwise: boolean): Promise<RotateOutcome> {
  return invoke<RotateOutcome>("rotate_images", { paths, clockwise });
}

export function setVisible(paths: string[]): Promise<void> {
  return invoke("set_visible", { paths });
}

export function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof (error as ApiError).code === "string" &&
    typeof (error as ApiError).message === "string"
  );
}

export function errorMessage(error: unknown): string {
  if (isApiError(error)) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong.";
}

// --- Local photo search (T5 backend contract; no UI yet) -------------------------------------

export function searchStatus(): Promise<SearchStatus> {
  return invoke<SearchStatus>("search_status");
}

/**
 * Search `folder` and its subfolders, or every searchable folder when `folder` is null.
 * `request` must grow with each search sent: an older one still running rejects with
 * `cancelled`, so a late answer never replaces a newer one.
 */
export function searchPhotos(
  request: number,
  query: string,
  folder: string | null,
  limit: number,
): Promise<SearchResults> {
  return invoke<SearchResults>("search_photos", { request, query, folder, limit });
}

/** Photos and folders by name in `folder` and its subfolders (or, without one, every searchable folder), best match first. No model. */
export function searchNames(
  query: string,
  folder: string | null,
  limit: number,
): Promise<NameResults> {
  return invoke<NameResults>("search_names", { query, folder, limit });
}

/** Withdraw search `request` and every older one. */
export function cancelSearch(request: number): Promise<void> {
  return invoke("cancel_search", { request });
}

/** Photos in `folder` and its subfolders with every one of `colors` (`#rrggbb`), best first. */
export function colorSearch(
  request: number,
  colors: string[],
  folder: string,
  limit: number,
): Promise<ColorResults> {
  return invoke<ColorResults>("color_search", { request, colors, folder, limit });
}

/** `photos` (word results) that have every one of `colors`, best match first. */
export function colorRank(
  request: number,
  photos: string[],
  colors: string[],
): Promise<ColorResults> {
  return invoke<ColorResults>("color_rank", { request, photos, colors });
}

/** Withdraw a color search (and every older one); its palette reading stops. */
export function cancelColorSearch(request: number): Promise<void> {
  return invoke("cancel_color_search", { request });
}

/** Photos of the last color search still waiting for their colors. */
export function colorSearchWaiting(): Promise<number> {
  return invoke<number>("color_search_waiting");
}

export function searchAddFolder(path: string): Promise<AddFolderOutcome> {
  return invoke<AddFolderOutcome>("search_add_folder", { path });
}

/** Resolves false when the folder was not listed. */
export function searchRemoveFolder(path: string): Promise<boolean> {
  return invoke<boolean>("search_remove_folder", { path });
}

/** Pause or resume all background preparation; searching keeps working. */
export function searchSetPaused(paused: boolean): Promise<void> {
  return invoke("search_set_paused", { paused });
}

export function searchCheckNow(): Promise<void> {
  return invoke("search_check_now");
}

/**
 * Download model `id` (the one in use or the one being switched to). Resolves once it is
 * installed; `searchCancelInstall` rejects it with `cancelled`.
 */
export function searchInstallModel(
  id: string,
  onProgress: (progress: InstallProgress) => void,
): Promise<void> {
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke("search_install_model", { id, onProgress: channel });
}

export function searchCancelInstall(): Promise<void> {
  return invoke("search_cancel_install");
}

/** Delete model `id` and everything prepared with it; folder choices are kept. */
export function searchRemoveModel(id: string): Promise<void> {
  return invoke("search_remove_model", { id });
}

/**
 * Make model `id` the one searches use: at once when the current one has nothing prepared,
 * otherwise once it has prepared every photo (the current one answers meanwhile).
 */
export function searchUseModel(id: string): Promise<UseModelOutcome> {
  return invoke<UseModelOutcome>("search_use_model", { id });
}

/** Stop switching: delete the incoming model and its index. False when none was running. */
export function searchCancelSwitch(): Promise<boolean> {
  return invoke<boolean>("search_cancel_switch");
}

export function onSearchModelChanged(
  handler: (model: SearchModelChanged) => void,
): Promise<UnlistenFn> {
  return listen<SearchModelChanged>("search-model-changed", (event) => handler(event.payload));
}

export function onSearchStatus(handler: (activity: SearchActivity) => void): Promise<UnlistenFn> {
  return listen<SearchActivity>("search-status", (event) => handler(event.payload));
}

// --- Cloud accounts (docs/proposals/cloud/, T1) ----------------------------------------------

/** Providers, connected accounts and whether a sign-in is running. Local data only. */
export function cloudStatus(): Promise<CloudStatus> {
  return invoke<CloudStatus>("cloud_status");
}

/**
 * Sign in through the system browser. Resolves with the account once the browser comes back;
 * rejects with `cancelled` after `cloudCancelConnect`, or `timed_out` after five minutes.
 */
export function cloudConnect(provider: CloudProviderKind): Promise<CloudAccount> {
  return invoke<CloudAccount>("cloud_connect", { provider });
}

export function cloudCancelConnect(): Promise<void> {
  return invoke("cloud_cancel_connect");
}

/** Confirm the saved sign-in still works; rejects with `signed_out` when it doesn't. */
export function cloudCheck(id: string): Promise<CloudAccount> {
  return invoke<CloudAccount>("cloud_check", { id });
}

/** Revoke the sign-in when the provider is reachable, and forget it here. */
export function cloudDisconnect(id: string): Promise<DisconnectOutcome> {
  return invoke<DisconnectOutcome>("cloud_disconnect", { id });
}

// --- App icon (docs/proposals/app-icon-picker.md) --------------------------------------------

/** The picked app icon and where it shows. */
export function appIconStatus(): Promise<AppIconStatus> {
  return invoke<AppIconStatus>("app_icon_status");
}

/** Pick the app icon. Applies at once; rejects with `appIconFailed` when it could not be shown. */
export function setAppIcon(icon: AppIconVariant): Promise<AppIconStatus> {
  return invoke<AppIconStatus>("set_app_icon", { icon });
}
