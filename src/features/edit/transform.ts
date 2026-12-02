/**
 * The rotate/flip algebra, mirrored from `gallery-core::edit` so the preview and the saved file
 * always agree. A transform is one of the eight elements of D4, stored as a signed 2×2 matrix
 * acting on centred pixel coordinates (x right, y down). Applying a user operation *after* the
 * current transform is matrix multiplication.
 *
 * Every element is "mirror horizontally (or not), then rotate clockwise by `quarterTurns`". That
 * pair is what crosses the IPC boundary, and `cssTransform` renders the same thing for preview.
 */
export interface Transform {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
}

export const IDENTITY: Transform = { a: 1, b: 0, c: 0, d: 1 };
const ROTATE_CW: Transform = { a: 0, b: -1, c: 1, d: 0 };
const ROTATE_CCW: Transform = { a: 0, b: 1, c: -1, d: 0 };
const FLIP_HORIZONTAL: Transform = { a: -1, b: 0, c: 0, d: 1 };
const FLIP_VERTICAL: Transform = { a: 1, b: 0, c: 0, d: -1 };

/** `first` applied, followed by `next` (matrix product `next × first`). */
// Not named `then`: an exported `then` makes the module a thenable and `await import()` hangs.
export function compose(first: Transform, next: Transform): Transform {
  // `|| 0` turns a negative zero into 0 so transforms compare and serialize predictably.
  return {
    a: next.a * first.a + next.b * first.c || 0,
    b: next.a * first.b + next.b * first.d || 0,
    c: next.c * first.a + next.d * first.c || 0,
    d: next.c * first.b + next.d * first.d || 0,
  };
}

export const rotatedCw = (t: Transform) => compose(t, ROTATE_CW);
export const rotatedCcw = (t: Transform) => compose(t, ROTATE_CCW);
export const flippedHorizontally = (t: Transform) => compose(t, FLIP_HORIZONTAL);
export const flippedVertically = (t: Transform) => compose(t, FLIP_VERTICAL);

export function equals(left: Transform, right: Transform): boolean {
  return left.a === right.a && left.b === right.b && left.c === right.c && left.d === right.d;
}

export const isIdentity = (t: Transform) => equals(t, IDENTITY);

/** Odd quarter turns swap width and height. */
export const swapsAxes = (t: Transform) => t.a === 0;

export function fromParts(quarterTurns: number, mirrored: boolean): Transform {
  let transform = mirrored ? FLIP_HORIZONTAL : IDENTITY;
  for (let turn = 0; turn < ((quarterTurns % 4) + 4) % 4; turn += 1) {
    transform = compose(transform, ROTATE_CW);
  }
  return transform;
}

export function decompose(t: Transform): { quarterTurns: number; mirrored: boolean } {
  for (const mirrored of [false, true]) {
    for (let quarterTurns = 0; quarterTurns < 4; quarterTurns += 1) {
      if (equals(fromParts(quarterTurns, mirrored), t)) return { quarterTurns, mirrored };
    }
  }
  throw new Error("not a D4 element");
}

/** Visual size after the transform for a source of `width × height`. */
export function visualSize(t: Transform, width: number, height: number) {
  return swapsAxes(t) ? { width: height, height: width } : { width, height };
}

/** CSS that draws an upright source the way the saved file will look. */
export function cssTransform(t: Transform): string {
  const { quarterTurns, mirrored } = decompose(t);
  // The transform list applies right to left: mirror first, then rotate.
  const parts = [
    quarterTurns ? `rotate(${quarterTurns * 90}deg)` : "",
    mirrored ? "scaleX(-1)" : "",
  ];
  return parts.filter(Boolean).join(" ") || "none";
}
