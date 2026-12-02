import { create } from "zustand";
import {
  FULL,
  applyRatio,
  isFull,
  presetRatio,
  rectForRatio,
  toPixels,
  transformRect,
  type AspectPreset,
  type ImageOp,
  type Rect,
} from "@/features/edit/crop";
import {
  IDENTITY,
  cssTransform,
  decompose,
  flippedHorizontally,
  flippedVertically,
  isIdentity,
  rotatedCcw,
  rotatedCw,
  visualSize,
  type Transform,
} from "@/features/edit/transform";
import type { EditPayload } from "@/types/gallery";

/** What an undo or redo step swaps in and out. */
export interface Snapshot {
  transform: Transform;
  crop: Rect | null;
  aspect: AspectPreset;
}

export interface EditSession extends Snapshot {
  path: string;
  /** The file's modification time when editing began, so a save can detect outside changes. */
  modifiedAtMs: number;
  /** Source size in the upright (EXIF-applied) orientation, before the user's edit. */
  width: number;
  height: number;
  past: Snapshot[];
  future: Snapshot[];
  saving: boolean;
}

interface EditState {
  session: EditSession | null;
  begin: (init: { path: string; modifiedAtMs: number; width: number; height: number }) => void;
  cancel: () => void;
  apply: (op: ImageOp) => void;
  /** Change the crop live while dragging. History is recorded once, by `commitCrop`. */
  setCrop: (crop: Rect | null) => void;
  /** Record the state before a crop gesture so undo can return to it. */
  commitCrop: (before: Snapshot) => void;
  setAspect: (aspect: AspectPreset) => void;
  reset: () => void;
  undo: () => void;
  redo: () => void;
  setSaving: (saving: boolean) => void;
}

const MAX_HISTORY = 100;

export const snapshotOf = (session: Snapshot): Snapshot => ({
  transform: session.transform,
  crop: session.crop,
  aspect: session.aspect,
});

function withHistory(session: EditSession, next: Partial<Snapshot>): EditSession {
  return {
    ...session,
    ...next,
    past: [...session.past, snapshotOf(session)].slice(-MAX_HISTORY),
    future: [],
  };
}

const operations: Record<ImageOp, (transform: Transform) => Transform> = {
  rotateCw: rotatedCw,
  rotateCcw: rotatedCcw,
  flipH: flippedHorizontally,
  flipV: flippedVertically,
};

export const useEditStore = create<EditState>()((set) => ({
  session: null,
  begin: ({ path, modifiedAtMs, width, height }) =>
    set({
      session: {
        path,
        modifiedAtMs,
        width,
        height,
        transform: IDENTITY,
        crop: null,
        aspect: "free",
        past: [],
        future: [],
        saving: false,
      },
    }),
  cancel: () => set({ session: null }),
  apply: (op) =>
    set(({ session }) => {
      if (!session) return {};
      return {
        session: withHistory(session, {
          transform: operations[op](session.transform),
          // The crop rides along with the image it was drawn on.
          crop: session.crop ? transformRect(session.crop, op) : null,
        }),
      };
    }),
  setCrop: (crop) => set(({ session }) => (session ? { session: { ...session, crop } } : {})),
  commitCrop: (before) =>
    set(({ session }) =>
      session
        ? {
            session: {
              ...session,
              past: [...session.past, before].slice(-MAX_HISTORY),
              future: [],
            },
          }
        : {},
    ),
  setAspect: (aspect) =>
    set(({ session }) => {
      if (!session || session.aspect === aspect) return {};
      const size = visualSize(session.transform, session.width, session.height);
      const ratio = presetRatio(aspect, size.width, size.height);
      let crop = session.crop;
      if (ratio !== null) {
        crop = session.crop
          ? applyRatio(session.crop, ratio, size.width, size.height)
          : rectForRatio(ratio, size.width, size.height);
      }
      // "Original" on an uncropped image changes nothing, so it leaves no crop behind.
      if (crop && isFull(crop, size.width, size.height)) crop = null;
      return { session: withHistory(session, { aspect, crop }) };
    }),
  reset: () =>
    set(({ session }) => {
      if (!session) return {};
      const untouched =
        isIdentity(session.transform) && session.crop === null && session.aspect === "free";
      if (untouched) return {};
      return { session: withHistory(session, { transform: IDENTITY, crop: null, aspect: "free" }) };
    }),
  undo: () =>
    set(({ session }) => {
      const previous = session?.past[session.past.length - 1];
      if (!session || !previous) return {};
      return {
        session: {
          ...session,
          ...previous,
          past: session.past.slice(0, -1),
          future: [snapshotOf(session), ...session.future],
        },
      };
    }),
  redo: () =>
    set(({ session }) => {
      const next = session?.future[0];
      if (!session || !next) return {};
      return {
        session: {
          ...session,
          ...next,
          past: [...session.past, snapshotOf(session)],
          future: session.future.slice(1),
        },
      };
    }),
  setSaving: (saving) => set(({ session }) => (session ? { session: { ...session, saving } } : {})),
}));

// ---- derived values ------------------------------------------------------------------------

export function visualDimensions(session: EditSession) {
  return visualSize(session.transform, session.width, session.height);
}

/** The crop that will actually be applied: `null` when it covers the whole image. */
export function effectiveCrop(session: EditSession): Rect | null {
  const { width, height } = visualDimensions(session);
  return session.crop && !isFull(session.crop, width, height) ? session.crop : null;
}

export function isDirty(session: EditSession): boolean {
  return !isIdentity(session.transform) || effectiveCrop(session) !== null;
}

/** Size in pixels of the file a save would produce, or `null` if the crop is empty. */
export function outputPixels(session: EditSession): { width: number; height: number } | null {
  const size = visualDimensions(session);
  const crop = effectiveCrop(session);
  if (!crop) return size;
  const pixels = toPixels(crop, size.width, size.height);
  return pixels ? { width: pixels.width, height: pixels.height } : null;
}

export function toPayload(session: EditSession): EditPayload {
  const { quarterTurns, mirrored } = decompose(session.transform);
  return { quarterTurns, mirrored, crop: effectiveCrop(session) };
}

export { FULL, cssTransform };
