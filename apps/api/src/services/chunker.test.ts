import { describe, expect, it } from "vitest";
import type { ParsedPage } from "../infrastructure/document-parser";
import { type Chunk, chunkDocument } from "./chunker";

const page = (pageNumber: number, markdown: string, extractionMethod = "native") =>
  ({ pageNumber, markdown, extractionMethod }) as ParsedPage;
const chunk = (...pages: string[]) =>
  chunkDocument(
    "Handbook",
    pages.map((markdown, i) => page(i + 1, markdown)),
  );
const contents = (chunks: Chunk[]) => chunks.map((c) => c.content);

const sentence = (n: number) => `Sentence number ${n} says that rule ${n} applies to everyone.`;
const sentences = (count: number) => Array.from({ length: count }, (_, i) => sentence(i)).join(" ");
const tableOf = (rowCount: number, value = "x") =>
  ["| Item | Limit |", "|---|---|"]
    .concat(Array.from({ length: rowCount }, (_, i) => `| Item ${i} | ${value}${i} |`))
    .join("\n");

describe("chunkDocument", () => {
  it("builds a complete chunk", () => {
    expect(chunk("# Leave\n\n## Annual\n\nYou get 15 days.")).toEqual([
      {
        chunkIndex: 0,
        pageStart: 1,
        pageEnd: 1,
        sectionPath: ["Leave", "Annual"],
        content: "Leave\n\nAnnual\n\nYou get 15 days.",
        embeddingText:
          "Document: Handbook > Leave > Annual > Page 1\nLeave\n\nAnnual\n\nYou get 15 days.",
        containsTable: false,
        extractionMethod: "native",
        tokenCount: 8,
      },
    ]);
  });

  it("keeps the breadcrumb out of content, and leaves out a missing section", () => {
    const [only] = chunk("Plain text.");
    expect(only).toMatchObject({
      content: "Plain text.",
      embeddingText: "Document: Handbook > Page 1\nPlain text.",
      sectionPath: [],
    });
  });

  it("numbers chunks across pages and keeps each page's extraction method", () => {
    const chunks = chunkDocument("Handbook", [page(1, "One."), page(2, "Two.", "vision")]);
    expect(chunks.map((c) => [c.chunkIndex, c.extractionMethod])).toEqual([
      [0, "native"],
      [1, "vision"],
    ]);
  });

  it.each([
    ["no pages", []],
    ["an empty page", [""]],
    ["a blank page", [" \n\n \t\n"]],
  ])("returns nothing for %s", (_name, pages) => {
    expect(chunk(...pages)).toEqual([]);
  });

  it("skips an empty page between others", () => {
    expect(chunk("One.", "", "Three.").map((c) => c.pageStart)).toEqual([1, 3]);
  });
});

describe("page boundaries", () => {
  it("never puts two pages in one chunk, even mid-sentence", () => {
    const chunks = chunk("The limit is", "15 days.");
    expect(contents(chunks)).toEqual(["The limit is", "15 days."]);
    expect(chunks.map((c) => [c.pageStart, c.pageEnd])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it("does not overlap across pages", () => {
    expect(contents(chunk(sentences(100), "Next page.")).at(-1)).toBe("Next page.");
  });

  it("continues a section on the next page without repeating its heading there", () => {
    const [, second] = chunk("# Leave\n\nOne.", "Two.");
    expect(second).toMatchObject({ sectionPath: ["Leave"], content: "Two." });
  });

  it("forgets the section after a missing page, which may have started another", () => {
    const chunks = chunkDocument("Handbook", [page(1, "# Leave\n\nOne."), page(3, "Three.")]);
    expect(chunks.map((c) => c.sectionPath)).toEqual([["Leave"], []]);
  });
});

describe("headings", () => {
  it("starts a chunk at every heading and tracks the path", () => {
    const markdown = "Intro.\n# A\n\na.\n## B\n\nb.\n### C\n\nc.\n## D\n\nd.\n# E\n\ne.";
    expect(chunk(markdown).map((c) => c.sectionPath.join("/"))).toEqual([
      "",
      "A",
      "A/B",
      "A/B/C",
      "A/D",
      "E",
    ]);
  });

  it("handles skipped levels", () => {
    const paths = chunk("### C\n\nc.\n# A\n\na.\n#### D\n\nd.").map((c) => c.sectionPath);
    expect(paths).toEqual([["C"], ["A"], ["A", "D"]]);
  });

  it("keeps headings with nothing under them", () => {
    expect(contents(chunk("# Title\n\n## Empty\n\n## Next\n\nText.\n\n# Last"))).toEqual([
      "Title\n\nEmpty\n\nNext\n\nText.",
      "Last",
    ]);
  });

  it.each(["#hashtag", "#1 priority", "a # b", "####### seven", "#"])(
    "does not take %s for a heading",
    (line) => {
      expect(chunk(line)).toMatchObject([{ content: line, sectionPath: [] }]);
    },
  );
});

describe("prose", () => {
  it("keeps text that fits in one chunk as it is, line breaks included", () => {
    const text = "Leave\naccrues monthly.\n\nAsk  your manager.";
    expect(contents(chunk(text))).toEqual([text]);
  });

  it("splits long text into chunks of about 500 tokens that overlap by about 80", () => {
    const text = sentences(200);
    const chunks = chunk(text);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(text).toContain(c.content);
      expect(c.tokenCount).toBeLessThanOrEqual(500);
      expect(c.content).toMatch(/^Sentence .* everyone\.$/s);
    }
    for (const c of chunks.slice(0, -1)) expect(c.tokenCount).toBeGreaterThan(450);
    for (const [i, c] of chunks.slice(1).entries()) {
      const before = chunks[i]?.content ?? "";
      const end = before.split(/(?<=\.) /).at(-1) ?? "";
      const overlap = c.content.slice(0, c.content.indexOf(end) + end.length);
      expect(before.endsWith(overlap)).toBe(true);
      expect(overlap.length / 4).toBeGreaterThan(60);
      expect(overlap.length / 4).toBeLessThanOrEqual(80);
    }
    for (let i = 0; i < 200; i++) expect(contents(chunks).join()).toContain(sentence(i));
  });

  it("never overlaps with half a sentence, which could drop a 'not'", () => {
    const long = `Contractors are not ${"really ".repeat(60)}eligible.`;
    const first = `${sentences(27)} ${long}`;
    expect(contents(chunk(`${first} ${sentences(10)}`))).toEqual([first, sentences(10)]);
  });

  it("shortens the overlap when the next sentence would make the chunk too long", () => {
    const long = `Contractors ${"really ".repeat(283)}work.`;
    expect(contents(chunk(`${sentences(10)} ${long}`))).toEqual([sentences(10), long]);
  });

  it("does not split at a list number, a decimal or an abbreviation", () => {
    const text = Array.from({ length: 150 }, (_, i) => `4. Pay 15.50 EUR by e.g. card ${i}`).join(
      "\n",
    );
    for (const content of contents(chunk(text))) {
      expect(content).toMatch(/^4\. Pay 15\.50 EUR/);
      expect(content).toMatch(/card \d+$/);
    }
  });

  it.each([
    ["words without punctuation", "word ".repeat(3_000)],
    ["one endless word", "x".repeat(20_000)],
    ["one endless word of surrogate pairs", `x${"😀".repeat(5_000)}`],
    ["Chinese", "员工每年享有十五天带薪年假。".repeat(400)],
  ])("cuts %s without losing anything", (_name, text) => {
    const chunks = chunk(text);
    expect(chunks.length).toBeGreaterThan(3);
    for (const { content, tokenCount } of chunks) {
      expect(tokenCount).toBeLessThanOrEqual(500);
      expect(text).toContain(content);
      expect(content).not.toMatch(/\p{Surrogate}/u);
    }
    expect(contents(chunks).join("").length).toBeGreaterThanOrEqual(
      text.trim().length - chunks.length,
    );
  });

  it("ends chunks at the end of a Chinese sentence", () => {
    for (const content of contents(chunk("员工每年享有十五天带薪年假。".repeat(400)))) {
      expect(content).toMatch(/^员工.*年假。$/);
    }
  });

  it("stays fast on hostile text", () => {
    const start = performance.now();
    for (const text of [" ", "\n ", ". ", '."', "|", "1. ", "- ", "|-", "#"]) {
      chunk(`a${text.repeat(100_000)}b`);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("tables", () => {
  it("turns every row into header and value pairs, under the text that leads into it", () => {
    expect(
      chunk("# Limits\n\nPer trip.\n\n| Item | Max |\n|:--|--:|\n| Taxi | 30 |\n| Meal | 45 |"),
    ).toMatchObject([
      {
        content: "Limits\n\nPer trip.\n\nItem: Taxi | Max: 30\nItem: Meal | Max: 45",
        containsTable: true,
        sectionPath: ["Limits"],
      },
    ]);
  });

  it("keeps a table of up to 1,000 tokens whole", () => {
    const chunks = chunk(tableOf(150));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.tokenCount).toBeGreaterThan(800);
  });

  it("splits a longer one between rows, with the caption and headers repeated", () => {
    const chunks = chunk(`# Rates 2026\n\n${tableOf(1_000)}`);
    expect(chunks.length).toBeGreaterThan(4);
    for (const { content, containsTable, tokenCount } of chunks) {
      expect(containsTable).toBe(true);
      expect(tokenCount).toBeLessThanOrEqual(1_080);
      const [caption, rows] = content.split("\n\n");
      expect(caption).toBe("Rates 2026");
      for (const row of rows?.split("\n") ?? [])
        expect(row).toMatch(/^Item: Item (\d+) \| Limit: x\1$/);
    }
    const all = contents(chunks).flatMap((content) => content.split("\n\n")[1]?.split("\n"));
    expect(all).toHaveLength(1_000);
    expect(new Set(all).size).toBe(1_000);
  });

  it("keeps long text before a table in its own chunks and repeats only its end", () => {
    const chunks = chunk(`${sentences(60)}\n\n${tableOf(3)}`);
    const table = chunks.at(-1);
    expect(chunks.map((c) => c.containsTable)).toEqual([false, false, true]);
    expect(table?.content).toContain(`${sentence(59)}\n\nItem: Item 0 | Limit: x0`);
    expect(table?.content).not.toContain(sentence(50));
    expect(chunks[1]?.content).toContain(sentence(59));
  });

  it("does not mix in the text after a table or another table", () => {
    const chunks = chunk(`${tableOf(1)}\n\nAfter.\n\n${tableOf(1, "y")}\n\n${tableOf(1, "z")}`);
    expect(contents(chunks)).toEqual([
      "Item: Item 0 | Limit: x0",
      "After.\n\nItem: Item 0 | Limit: y0",
      "Item: Item 0 | Limit: z0",
    ]);
  });

  it("keeps a wide row whole", () => {
    const columns = Array.from({ length: 100 }, (_, i) => i);
    const line = (cell: (i: number) => string) => `| ${columns.map(cell).join(" | ")} |`;
    const row = (n: number) => line((i) => `value ${n}-${i}`);
    const table = [line((i) => `Long header ${i}`), line(() => "---"), row(1), row(2), row(3)];
    const chunks = chunk(table.join("\n"));
    const rows = contents(chunks).flatMap((content) => content.split("\n"));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.split(" | ")).toHaveLength(100);
  });

  it("cuts a row too long to embed, losing nothing", () => {
    const value = "word ".repeat(4_000).trim();
    const chunks = chunk(`| A | B |\n|---|---|\n| key | ${value} |`);
    expect(chunks.length).toBeGreaterThan(4);
    for (const c of chunks) expect(c).toMatchObject({ containsTable: true });
    expect(contents(chunks).join(" ").match(/word/g)).toHaveLength(4_000);
  });

  it.each([
    ["escaped pipes", "| A | B |\n|---|---|\n| x \\| y | 1 \\|\\| 2 |", "A: x | y | B: 1 || 2"],
    ["an escaped pipe at the end", "A | B\n---|---\nx | y\\|", "A: x | B: y|"],
    ["no outer pipes", "A | B\n--- | ---\n1 | 2", "A: 1 | B: 2"],
    ["a single column", "| A |\n|---|\n| 1 |", "A: 1"],
    ["too many cells", "| A |\n|---|\n| 1 | 2 | 3 |", "A: 1 | 2 | 3"],
    ["too few cells", "| A | B | C |\n|---|---|---|\n| 1 |", "A: 1"],
    ["empty cells", "| A | B | C |\n|---|---|---|\n| 1 | | 3 |", "A: 1 | C: 3"],
    ["an empty header", "| | B |\n|---|---|\n| x | 1 |", "x | B: 1"],
    [
      "an empty row",
      "| A | B |\n|---|---|\n| 1 | 2 |\n| | |\n| 3 | 4 |",
      "A: 1 | B: 2\nA: 3 | B: 4",
    ],
    ["only empty rows", "| A | B |\n|---|---|\n| | |", "A | B"],
    ["no rows", "| A | B |\n|---|---|", "A | B"],
    [
      "a delimiter that does not match",
      "| A | B | C |\n|---|\n| 1 | 2 | 3 |",
      "A: 1 | B: 2 | C: 3",
    ],
    ["line breaks in a cell", "| A |\n|---|\n| one<br>two <br/> three |", "A: one two three"],
    [
      "Windows line endings",
      "# T\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n",
      "T\n\nA: 1 | B: 2",
    ],
    ["a page that starts mid-table", "| 1 | 2 |\n| 3 | 4 |", "| 1 | 2 |\n| 3 | 4 |"],
  ])("handles %s", (_name, markdown, expected) => {
    expect(contents(chunk(markdown))).toEqual([expected]);
  });

  it("does not take text with pipes or a rule for a table", () => {
    const chunks = chunk("Use a | b here.\n---\nOr c | d.");
    expect(chunks).toMatchObject([{ containsTable: false }]);
  });

  it("never cuts inside a row of a table without a header", () => {
    const rows = Array.from({ length: 300 }, (_, i) => `| Item ${i} | Mr. ${i} |`).join("\n");
    for (const content of contents(chunk(rows))) {
      for (const row of content.split("\n")) expect(row).toMatch(/^\| Item (\d+) \| Mr\. \1 \|$/);
    }
  });
});
