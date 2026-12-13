import { COLOR_NAME_ALIASES, COLOR_NAMES, colorName } from "@/features/search/color-names";
import { MAX_SEARCH_COLORS } from "@/types/search";

/**
 * Colors typed in the search field (color T5, `docs/interaction.md`, AI Search): `#` and six hex
 * digits, or the short `#fa0`, or `#` and a color name (`#blue`, decided 2026-12-13), case
 * ignored. Without the `#` it stays a word (`facade`, `c0ffee`, `blue`).
 * A code becomes a pill once it is finished: when the cursor is no longer in or at the end of it
 * (a space typed after it, the cursor moved away), or at once on paste, Enter or leaving the field.
 */

const HEX_CODE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * The color a typed code stands for: `#rrggbb` (lowercase) for a hex code, the name for `#name`;
 * null when `token` is not a color.
 */
export function parseColorCode(token: string): string | null {
  if (!HEX_CODE.test(token)) return token.startsWith("#") ? colorName(token.slice(1)) : null;
  const digits = token.slice(1).toLowerCase();
  const full =
    digits.length === 3
      ? digits
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : digits;
  return `#${full}`;
}

/** Every name and alias, for telling a name being typed. */
const NAME_WORDS = [...Object.keys(COLOR_NAMES), ...Object.keys(COLOR_NAME_ALIASES)];

/**
 * The words to search while typing: none while the text is only a color code on its way (`#`,
 * `#c0`, `#c0392b`, `#bl`, `#blue`), so typing a code does not search for it, and then show
 * nothing found, before it becomes a pill. Enter in the field searches the text as it is (a file
 * named `#1234`).
 */
export function wordsToSearch(text: string): string {
  const word = text.trim();
  if (/^#[0-9a-f]{0,6}$/i.test(word)) return "";
  const typed = word.slice(1).toLowerCase();
  if (word.startsWith("#") && NAME_WORDS.some((name) => name.startsWith(typed))) return "";
  return text;
}

export interface TakenColors {
  /** The field's text with the finished codes taken out. */
  text: string;
  /** Where the cursor goes in `text`. */
  cursor: number;
  /** The colors already there, then the finished codes in typed order, without repeats. */
  colors: string[];
  /** A finished code was left as text because five colors were already there. */
  overflow: boolean;
}

/**
 * Take the finished color codes out of `text` (the field's words, the cursor at `cursor`) and add
 * them to `colors`. `finishAll` finishes the code at the cursor too (paste, Enter, leaving the
 * field). A code is taken with one space next to it, so the words keep single spaces. A color that
 * is already a pill is taken without adding a second one. Past five colors a code stays text.
 */
export function takeColors(
  text: string,
  cursor: number,
  colors: readonly string[],
  finishAll: boolean,
): TakenColors {
  const next = [...colors];
  let overflow = false;
  let out = "";
  let outCursor = cursor;
  let last = 0;
  let endsText = false;
  for (const match of text.matchAll(/\S+/g)) {
    const start = match.index;
    const end = start + match[0].length;
    const color = parseColorCode(match[0]);
    if (!color) continue;
    const typing = !finishAll && cursor >= start && cursor <= end;
    if (typing) continue;
    if (!next.includes(color) && next.length >= MAX_SEARCH_COLORS) {
      overflow = true;
      continue;
    }
    if (!next.includes(color)) next.push(color);
    // The code and one space after it; a code that ends the text takes the space before it.
    const cutStart = start;
    let cutEnd = end;
    if (/\s/.test(text[end] ?? "")) cutEnd += 1;
    else endsText = true;
    out += text.slice(last, cutStart);
    if (cursor >= cutEnd) outCursor -= cutEnd - cutStart;
    else if (cursor > cutStart) outCursor -= cursor - cutStart;
    last = cutEnd;
  }
  out += text.slice(last);
  if (endsText && /\s$/.test(out)) out = out.slice(0, -1);
  return {
    text: out,
    cursor: Math.max(0, Math.min(outCursor, out.length)),
    colors: next,
    overflow,
  };
}
