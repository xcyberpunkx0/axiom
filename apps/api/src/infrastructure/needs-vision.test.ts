import type { StructuredTextItem } from "unpdf";
import { describe, expect, it } from "vitest";
import { findLetterheads, isTableLike, needsVision } from "./needs-vision";

const none = new Set<string>();
const page = (nativeChars: number, shares: number[] = [], tableLike = false) => ({
  nativeChars,
  tableLike,
  images: shares.map((share, i) => ({ id: `image${i}`, share })),
});

describe("needsVision", () => {
  it.each([
    ["little text", page(199), true],
    ["enough text", page(200), false],
    ["a table", page(1000, [], true), true],
    ["an image of exactly a quarter page", page(1000, [0.25]), false],
    ["a larger image", page(1000, [0.26]), true],
    ["a figure sliced into strips", page(1000, [0.1, 0.1, 0.1]), true],
    ["a full-page background behind text", page(301, [0.96]), false],
    ["a full-page image with little text", page(300, [0.96]), true],
    ["a nearly full-page image", page(1000, [0.95]), true],
    ["a background plus a large figure", page(1000, [1, 0.3]), true],
  ])("%s", (_name, signals, expected) => {
    expect(needsVision(signals, none)).toBe(expected);
  });

  it("ignores letterheads, but not images without an id", () => {
    expect(needsVision(page(1000, [0.5]), new Set(["image0"]))).toBe(false);
    const unknown = { ...page(1000), images: [{ id: null, share: 0.5 }] };
    expect(needsVision(unknown, new Set(["image0"]))).toBe(true);
  });
});

describe("findLetterheads", () => {
  const logo = [{ id: "logo", share: 0.3 }];

  it("needs more than half of all pages", () => {
    expect(findLetterheads([logo, logo, []], 3)).toEqual(new Set(["logo"]));
    expect(findLetterheads([logo, logo, [], []], 4)).toEqual(none);
  });

  it("counts an image once per page", () => {
    expect(findLetterheads([[...logo, ...logo], [], []], 3)).toEqual(none);
  });

  it("does not treat a one-page document's only image as a letterhead", () => {
    expect(findLetterheads([logo], 1)).toEqual(none);
  });

  it("never matches images without an id", () => {
    const unknown = [{ id: null, share: 0.3 }];
    expect(findLetterheads([unknown, unknown], 2)).toEqual(none);
  });
});

describe("isTableLike", () => {
  const item = (str: string, x: number, y: number): StructuredTextItem => ({
    ...{ str, x, y, width: str.length * 5, height: 10, fontSize: 10 },
    ...{ fontFamily: "", dir: "ltr" as const, hasEOL: false },
  });
  const grid = (rows: string[][], step = 150) =>
    rows.flatMap((cells, r) => cells.map((cell, c) => item(cell, c * step, 700 - r * 20)));

  it("recognises rows of short cells, in any stream order", () => {
    const items = grid([
      ["Region", "Revenue", "Growth"],
      ["North", "4,182", "7.3%"],
      ["South", "2,965", "-1.8%"],
    ]);
    expect(isTableLike(items)).toBe(true);
    expect(isTableLike(items.toSorted((a, b) => a.x - b.x))).toBe(true);
  });

  it("recognises two columns when they hold numbers", () => {
    expect(isTableLike(grid(Array(3).fill(["Annual leave", "15 days"])))).toBe(true);
    expect(isTableLike(grid(Array(3).fill(["Annual leave", "Sick leave"])))).toBe(false);
  });

  it.each([
    ["two rows", Array(2).fill(["a", "b", "c"])],
    ["bullets", Array(5).fill(["•", "Keep 3 receipts"])],
    ["numbered clauses", Array(5).fill(["1.2", "Submit within 30 days"])],
    [
      "two-column prose",
      Array(9).fill([
        "Text of a column that runs on for 60 days",
        "and a second one that is just as long",
      ]),
    ],
  ])("ignores %s", (_name, rows: string[][]) => {
    expect(isTableLike(grid(rows, 300))).toBe(false);
  });
});
