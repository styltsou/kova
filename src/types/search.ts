/**
 * Local photo search: the backend contract (T5). Mirrors `src-tauri/src/search.rs`.
 * No UI uses it yet; T6 builds on it.
 */
import type { MediaKind } from "@/types/gallery";

export type SearchRuntime = "unloaded" | "loading" | "ready" | "busy" | "unloading" | "failed";

export type SearchStage = "checking" | "identifying" | "embedding";

export interface PassProgress {
  stage: SearchStage;
  /** The model this stage prepares photos for: its id and name. */
  model: string;
  modelName: string;
  /** Photos prepared so far, across all searchable folders. */
  ready: number;
  /** Known while embedding: photos that will be prepared in all. */
  total: number | null;
}

/** What the background worker is doing; also sent as the `search-status` event. */
export interface SearchActivity {
  runtime: SearchRuntime;
  runtimeError: string | null;
  /** All background preparation paused; searching still works. */
  paused: boolean;
  progress: PassProgress | null;
  lastError: string | null;
  /** The model searches use, and the one being prepared to replace it (ids). */
  activeModel: string;
  incomingModel: string | null;
  /** Switches completed since launch. */
  switches: number;
}

export type SearchModelState = "absent" | "partial" | "installed" | "damaged";

export interface SearchModel {
  id: string;
  /** The model's own name ("SigLIP 2 Base"). */
  name: string;
  /** Its trade-off in a few words. */
  summary: string;
  sizeBytes: number;
  license: string;
  attribution: string;
  state: SearchModelState;
  /** For `partial`: what a resumed download keeps. */
  downloadedBytes: number;
  /** `active`: searches use it. `incoming`: being prepared to replace it. */
  role: SearchModelRole;
  /** For the incoming model: how much of the library it has prepared. */
  progress: ModelProgress | null;
}

export type SearchModelRole = "active" | "incoming" | "none";

export interface ModelProgress {
  ready: number;
  unusable: number;
  /** Photos found in the searchable folders. */
  total: number;
}

/** What choosing a model did: nothing, replaced it at once, or started preparing it. */
export type UseModelOutcome = "unchanged" | "switched" | "switching";

/** Sent as `search-model-changed` when a switch completes. */
export interface SearchModelChanged {
  id: string;
  name: string;
}

export interface SearchFolder {
  path: string;
}

export type FolderCoverageState = "ready" | "unavailable";

export interface FolderCoverage {
  path: string;
  state: FolderCoverageState;
  lastCompleteCheckMs: number | null;
  lastCheckIncomplete: boolean;
  /** Photos found in the folder, nested searchable folders included. */
  photos: number;
  /** Of those, photos ready to search. */
  ready: number;
  /** Of those, photos that could not be prepared. */
  unusable: number;
}

export type CoverageKind = "full" | "partial" | "none";

export interface Coverage {
  /** Whether every folder in the scope is ready to search. */
  kind: CoverageKind;
  /** Photos a search looks at. */
  searched: number;
  /** Photos still being prepared. */
  waiting: number;
  /** Photos that could not be prepared. */
  unusable: number;
  folders: FolderCoverage[];
}

export interface SearchStatus {
  /** The model search uses. */
  model: SearchModel;
  /** Every model Kova offers, in the order setup offers them, the one in use included. */
  models: SearchModel[];
  activity: SearchActivity;
  folders: SearchFolder[];
  coverage: Coverage;
  installing: boolean;
}

export interface SearchHit {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  kind: MediaKind;
  score: number;
  /** The score reaches the active model's close-match floor. */
  close: boolean;
}

/** A folder whose name matches; `strong`: the whole name, its start, or a word in it. */
export interface NameFolderHit {
  path: string;
  name: string;
  strong: boolean;
}

/** A photo whose name matches; `strong` as for folders. */
export interface NameFileHit {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  kind: MediaKind;
  strong: boolean;
}

/** Best match first. */
export interface NameResults {
  folders: NameFolderHit[];
  files: NameFileHit[];
}

export interface SearchResults {
  request: number;
  query: string;
  /** Changes whenever the searched index was rebuilt. */
  generation: number;
  hits: SearchHit[];
  /** Results dropped because the file changed or disappeared since it was prepared. */
  staleSkipped: number;
  /** Too many results were stale to fill the page; a later search may find more. */
  validationExhausted: boolean;
  coverage: Coverage;
}

export type AddFolderOutcome =
  | { kind: "added"; path: string; covers: string[] }
  | { kind: "addedCovered"; path: string; coveredBy: string }
  | { kind: "alreadyListed"; path: string };

export type InstallPhase = "downloading" | "verifying" | "activating";

export interface InstallProgress {
  /** The model being downloaded. */
  model: string;
  phase: InstallPhase;
  doneBytes: number;
  totalBytes: number;
}

/** Most results one search returns; matches `MAX_RESULTS` in gallery-core. */
export const SEARCH_MAX_RESULTS = 100;

/** Longest query accepted, in characters; matches `MAX_QUERY_CHARS` in gallery-core. */
export const SEARCH_MAX_QUERY_CHARS = 500;

/** Color search (color T4/T5). Mirrors `ColorResultsDto` in `src-tauri/src/dto/metadata.rs`. */
export interface ColorHit {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  kind: MediaKind;
  /** 0 to 1; never shown. */
  relevance: number;
}

export interface ColorCoverage {
  /** Photos searched (the folder's, or the given word results that are photos). */
  photos: number;
  /** Photos whose colors are known. */
  ready: number;
  /** Photos whose colors are still being read; searching again later finds more. */
  waiting: number;
  /** The folder was too large to list whole. */
  truncated: boolean;
}

export interface ColorResults {
  request: number;
  /** The colors searched, `#rrggbb`, after near-duplicates were merged. */
  colors: string[];
  hits: ColorHit[];
  coverage: ColorCoverage;
}

/** Colors one search takes at most. */
export const MAX_SEARCH_COLORS = 5;
/** Photos of a folder Kova lists for color search at most. */
export const COLOR_SEARCH_MAX_PHOTOS = 200_000;
