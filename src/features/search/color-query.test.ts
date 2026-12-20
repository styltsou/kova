import { afterEach, describe, expect, it, vi } from "vitest";
import { parseColorCode, takeColors, wordsToSearch } from "@/features/search/color-query";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  return { ...actual, colorSearchWaiting: vi.fn(async () => 0) };
});

describe("typed colors (docs/interaction.md, AI Search)", () => {
  it("reads # and six or three hex digits, case ignored, as #rrggbb", () => {
    expect(parseColorCode("#3A74D4")).toBe("#3a74d4");
    expect(parseColorCode("#fa0")).toBe("#ffaa00");
    for (const word of ["facade", "c0ffee", "#12345", "#1234567", "#ggg", "#", "#+12345"]) {
      expect(parseColorCode(word)).toBeNull();
    }
  });

  it("takes a code once a space follows it, keeping single spaces in the words", () => {
    expect(takeColors("beach #3a74d4 ", 14, [], false)).toEqual({
      text: "beach ",
      cursor: 6,
      colors: ["#3a74d4"],
      overflow: false,
    });
    expect(takeColors("#3a74d4 beach", 13, [], false).text).toBe("beach");
    expect(takeColors("sunny #fa0 beach", 16, [], false).text).toBe("sunny beach");
  });

  it("leaves the code at the cursor while it is being typed", () => {
    // #fa0 on the way to #fa0c3e.
    expect(takeColors("beach #fa0", 10, [], false)).toMatchObject({
      text: "beach #fa0",
      colors: [],
    });
    // Editing a code in the middle of the words.
    expect(takeColors("#fa0 beach", 4, [], false).colors).toEqual([]);
    // Moved away from it: finished.
    expect(takeColors("#fa0 beach", 10, [], false)).toMatchObject({
      text: "beach",
      cursor: 5,
      colors: ["#ffaa00"],
    });
  });

  it("finishes every code on paste, Enter or leaving the field", () => {
    expect(takeColors("#3a74d4", 7, [], true)).toMatchObject({ text: "", colors: ["#3a74d4"] });
    expect(takeColors("red #c0392b #2f4f7f", 19, [], true)).toMatchObject({
      text: "red",
      colors: ["#c0392b", "#2f4f7f"],
    });
  });

  it("adds a color already there only once, and keeps a sixth as text", () => {
    expect(takeColors("#C0392B ", 8, ["#c0392b"], false)).toMatchObject({
      text: "",
      colors: ["#c0392b"],
      overflow: false,
    });
    const five = ["#000000", "#111111", "#222222", "#333333", "#444444"];
    expect(takeColors("#555555 ", 8, five, false)).toEqual({
      text: "#555555 ",
      cursor: 8,
      colors: five,
      overflow: true,
    });
  });

  it("moves the cursor back by what was taken before it", () => {
    // Typing after "sun|" with a finished code before it.
    expect(takeColors("#3a74d4 sun beach", 11, [], false)).toMatchObject({
      text: "sun beach",
      cursor: 3,
    });
    // A code after the cursor leaves the cursor where it was.
    expect(takeColors("sun #3a74d4 beach", 2, [], false)).toMatchObject({
      text: "sun beach",
      cursor: 2,
    });
  });
});

describe("color names", () => {
  it("reads # and a known name as that name, case ignored", () => {
    expect(parseColorCode("#blue")).toBe("blue");
    expect(parseColorCode("#White")).toBe("white");
    // Only basic colors are names: these are words (T6, 2026-12-20).
    for (const dropped of ["#teal", "#brown", "#beige", "#gray", "#grey"]) {
      expect(parseColorCode(dropped)).toBeNull();
    }
    // Without the # it is a word; an unknown name is not a color.
    expect(parseColorCode("blue")).toBeNull();
    expect(parseColorCode("#papayawhip")).toBeNull();
  });

  it("takes a finished name like a hex code, and keeps one pill per name", () => {
    expect(takeColors("sunset #orange #pink ", 21, [], false)).toMatchObject({
      text: "sunset ",
      colors: ["orange", "pink"],
    });
    expect(takeColors("#Black ", 7, ["black"], false)).toMatchObject({
      text: "",
      colors: ["black"],
    });
    // On its way: #blu is still being typed.
    expect(takeColors("#blu", 4, [], false).colors).toEqual([]);
  });

  it("searches nothing while a name is typed", () => {
    for (const text of ["#b", "#bl", "#blu", "#blue", "#gre", "#whi"]) {
      expect(wordsToSearch(text)).toBe("");
    }
    expect(wordsToSearch("#blueberry")).toBe("#blueberry");
    expect(wordsToSearch("#zzz")).toBe("#zzz");
  });
});

describe("words while a code is typed", () => {
  it("searches nothing for text that is only a hex code on its way", () => {
    for (const text of ["#", "#c0", "#c0392b", " #FA0 ", "#123456"]) {
      expect(wordsToSearch(text)).toBe("");
    }
    for (const text of ["beach", "beach #c0", "#c0392b9", "#xyz", "a#b", "#c0 beach"]) {
      expect(wordsToSearch(text)).toBe(text);
    }
  });
});

describe("waiting for palettes", () => {
  afterEach(() => vi.useRealTimers());

  it("asks every 3 seconds and says once fewer photos wait", async () => {
    vi.useFakeTimers();
    const { colorSearchWaiting } = await import("@/lib/bindings");
    const { watchColorWaiting } = await import("@/features/search/field-search");
    vi.mocked(colorSearchWaiting).mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    const fewer = vi.fn();
    const stop = watchColorWaiting(5, fewer);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fewer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fewer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(colorSearchWaiting).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not ask when nothing waits", async () => {
    vi.useFakeTimers();
    const { colorSearchWaiting } = await import("@/lib/bindings");
    const { watchColorWaiting } = await import("@/features/search/field-search");
    vi.mocked(colorSearchWaiting).mockClear();
    watchColorWaiting(0, () => undefined);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(colorSearchWaiting).not.toHaveBeenCalled();
  });
});
