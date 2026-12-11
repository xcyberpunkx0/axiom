import type { StructuredTextItem } from "unpdf";
import { describe, expect, it } from "vitest";
import { cleanText, toMarkdownPages } from "./native-markdown";

/** One line of text, as pdfjs reports it. */
function line(str: string, y: number, fontSize = 10): StructuredTextItem {
  return {
    str,
    x: 50,
    y,
    width: str.length * 5,
    height: fontSize,
    fontSize,
    fontFamily: "sans-serif",
    dir: "ltr",
    hasEOL: true,
  };
}

const body = "Employees receive paid leave every year, as described in the sections below.";

describe("toMarkdownPages", () => {
  it("turns larger text into headings, biggest first", () => {
    const pages = toMarkdownPages([
      [line("Handbook", 700, 20), line("Leave", 670, 14), line(body, 650), line(body, 638)],
    ]);
    expect(pages).toEqual([`# Handbook\n\n## Leave\n\n${body}\n${body}`]);
  });

  it("uses the same heading sizes on every page", () => {
    const [, second] = toMarkdownPages([
      [line("Handbook", 700, 20), line(body, 650)],
      [line("Leave", 700, 14), line(body, 650)],
    ]);
    expect(second).toBe(`## Leave\n\n${body}`);
  });

  it("joins a heading that wraps onto a second line", () => {
    const [page] = toMarkdownPages([
      [line("Rules for travelling", 700, 20), line("abroad", 676, 20), line(body, 640)],
    ]);
    expect(page).toBe(`# Rules for travelling abroad\n\n${body}`);
  });

  it("keeps large numbers and long large text as body", () => {
    const long = "word ".repeat(30).trim();
    const bodyLines = [500, 488, 476].map((y) => line(body, y));
    const [page] = toMarkdownPages([[line("2026", 700, 20), line(long, 600, 20), ...bodyLines]]);
    expect(page).not.toContain("#");
  });

  it("starts a paragraph at a wide gap and at a new column", () => {
    const [page] = toMarkdownPages([
      [line("one", 700), line("two", 688), line("three", 660), line("four", 700)],
    ]);
    expect(page).toBe("one\ntwo\n\nthree\n\nfour");
  });

  it("joins the pieces of one line", () => {
    const [page] = toMarkdownPages([
      [{ ...line("Annual ", 700), hasEOL: false }, line("leave", 700)],
    ]);
    expect(page).toBe("Annual leave");
  });

  it("returns an empty string for an empty page", () => {
    expect(toMarkdownPages([[], [line(body, 700)]])).toEqual(["", body]);
  });
});

describe("cleanText", () => {
  it("drops characters Postgres would reject, but keeps line breaks and emoji", () => {
    expect(cleanText(" a\u0000b\u0007\n\tc\ud800 \u{1f600}\n")).toBe("ab\n\tc \u{1f600}");
  });
});
