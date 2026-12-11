import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, type PDFPage, PDFPageLeaf, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createPdf } from "../testing";
import {
  createDocumentParser,
  MAX_CONCURRENT_VISION_CALLS,
  MAX_VISION_PAGES,
  type Transcript,
} from "./document-parser";

const fixture = readFileSync(new URL("../../tests/fixtures/handbook.pdf", import.meta.url));
const scan = readFileSync(new URL("../../tests/fixtures/handbook-scan.jpg", import.meta.url));

const content = (markdown: string): Transcript => ({ status: "content", markdown });
const blank: Transcript = { status: "blank", markdown: "" };
const unreadable: Transcript = { status: "unreadable", markdown: "" };

/** Answers each vision page in turn, whatever is on it. */
function parserAnswering(...transcripts: Transcript[]) {
  const answers = [...transcripts];
  return createDocumentParser(() => Promise.resolve(answers.shift() ?? blank));
}

describe("page methods", () => {
  it("reads the fixture's prose natively, and its table and scan by vision", async () => {
    const result = await parserAnswering(content("the table"), content("the scan")).parse(fixture);
    expect(result).toMatchObject({
      pageCount: 3,
      indexedPageCount: 3,
      visionPageCount: 2,
      skippedPageCount: 0,
      warnings: [],
    });
    const [prose, ...rest] = result.pages;
    expect(prose).toMatchObject({ pageNumber: 1, extractionMethod: "native" });
    expect(prose?.markdown).toContain("## Annual leave\n\nFull-time employees receive 15 days");
    expect(rest).toEqual([
      { pageNumber: 2, markdown: "the table", extractionMethod: "vision" },
      { pageNumber: 3, markdown: "the scan", extractionMethod: "vision" },
    ]);
  });

  it("leaves the caller's file usable", async () => {
    const copy = Buffer.from(fixture);
    await parserAnswering(content("a"), content("b")).parse(copy);
    expect(copy.equals(fixture)).toBe(true);
  });
});

// Pages from createPdf have no text, so every one of them needs vision.
describe("transcript statuses", () => {
  it("indexes a page with content", async () => {
    const result = await parserAnswering(content("text")).parse(await createPdf(1));
    expect(result).toEqual({
      pages: [{ pageNumber: 1, markdown: "text", extractionMethod: "vision" }],
      pageCount: 1,
      indexedPageCount: 1,
      visionPageCount: 1,
      skippedPageCount: 0,
      warnings: [],
    });
  });

  it("leaves out a blank page without counting it as skipped", async () => {
    const result = await parserAnswering(content("text"), blank).parse(await createPdf(2));
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1]);
    expect(result).toMatchObject({
      pageCount: 2,
      indexedPageCount: 1,
      visionPageCount: 2,
      skippedPageCount: 0,
      warnings: [],
    });
  });

  // The fixture's second page has native text of its own.
  it.each([
    ["blank", blank],
    ["unreadable", unreadable],
    ["content without any text", content(" ")],
  ])("falls back to native text on a page called %s", async (_name, transcript) => {
    const result = await parserAnswering(transcript, content("the scan")).parse(fixture);
    expect(result).toMatchObject({
      indexedPageCount: 3,
      visionPageCount: 2,
      skippedPageCount: 0,
      warnings: ["PARTIALLY_UNREADABLE"],
    });
    expect(result.pages[1]).toMatchObject({ pageNumber: 2, extractionMethod: "native" });
    expect(result.pages[1]?.markdown).toContain("Annual");
  });

  // Its third page is a scan without any native text.
  it.each([
    ["blank", blank],
    ["unreadable", unreadable],
  ])("skips a scan called %s, and says so", async (_name, transcript) => {
    const result = await parserAnswering(content("the table"), transcript).parse(fixture);
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
    expect(result).toMatchObject({ skippedPageCount: 1, warnings: ["UNREADABLE_PAGES"] });
  });

  it("tells skipped and partly read pages apart", async () => {
    const result = await parserAnswering(unreadable, blank).parse(fixture);
    expect(result).toMatchObject({
      indexedPageCount: 2,
      skippedPageCount: 1,
      warnings: ["PARTIALLY_UNREADABLE", "UNREADABLE_PAGES"],
    });
  });

  it.each([
    ["only a letterhead", true, 0.5],
    ["only a small image", false, 0.2],
  ])("believes blank on a page with %s", async (_name, repeated, share) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const image = await doc.embedJpg(scan);
    const draw = (page: PDFPage) =>
      page.drawImage(image, { width: page.getWidth(), height: page.getHeight() * share });
    for (let i = 0; i < 2; i++) {
      const page = doc.addPage();
      page.drawText("Employees may take leave as set out below.\n".repeat(10), {
        x: 50,
        y: 750,
        size: 11,
        font,
      });
      if (repeated) draw(page);
    }
    draw(doc.addPage());

    const result = await parserAnswering(blank).parse(await doc.save());
    expect(result).toMatchObject({ visionPageCount: 1, skippedPageCount: 0, warnings: [] });
  });

  it("does not index a stray mark on a page called blank", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.addPage().drawText(" . ");
    const result = await parserAnswering(content("text"), blank).parse(await doc.save());
    expect(result).toMatchObject({ indexedPageCount: 1, skippedPageCount: 0, warnings: [] });
  });

  it("counts an unreadable page as skipped and warns", async () => {
    const answers = [unreadable, content("text"), unreadable];
    const result = await parserAnswering(...answers).parse(await createPdf(3));
    expect(result.pages.map((page) => page.pageNumber)).toEqual([2]);
    expect(result).toMatchObject({
      indexedPageCount: 1,
      visionPageCount: 3,
      skippedPageCount: 2,
      warnings: ["UNREADABLE_PAGES"],
    });
  });

  it.each(["blank", "unreadable"] as const)("never indexes text sent with %s", async (status) => {
    const remark = { status, markdown: "No content could be read." };
    const result = await parserAnswering(content("text"), remark).parse(await createPdf(2));
    expect(result.pages.map((page) => page.markdown)).toEqual(["text"]);
  });

  it("treats content without any text as unreadable", async () => {
    const answers = [content("text"), content(" \u0000\n")];
    const result = await parserAnswering(...answers).parse(await createPdf(2));
    expect(result).toMatchObject({ skippedPageCount: 1, warnings: ["UNREADABLE_PAGES"] });
  });

  it.each([
    ["blank", blank],
    ["unreadable", unreadable],
  ])("fails a document whose pages are all %s", async (_name, transcript) => {
    const parser = parserAnswering(transcript, transcript);
    await expect(parser.parse(await createPdf(2))).rejects.toMatchObject({ code: "NO_CONTENT" });
  });
});

describe("vision limits", () => {
  it("stops at the cap, counts the rest as skipped and warns", async () => {
    let calls = 0;
    const parser = createDocumentParser(async () => content(`page ${++calls}`));
    const result = await parser.parse(await createPdf(MAX_VISION_PAGES + 2));
    expect(calls).toBe(MAX_VISION_PAGES);
    expect(result).toMatchObject({
      pageCount: MAX_VISION_PAGES + 2,
      indexedPageCount: MAX_VISION_PAGES,
      visionPageCount: MAX_VISION_PAGES,
      skippedPageCount: 2,
      warnings: ["VISION_PAGE_LIMIT_REACHED"],
    });
  });

  it("does not warn at exactly the cap", async () => {
    const parser = createDocumentParser(async () => content("text"));
    const result = await parser.parse(await createPdf(MAX_VISION_PAGES));
    expect(result).toMatchObject({ skippedPageCount: 0, warnings: [] });
  });

  it("reports both warnings together", async () => {
    let calls = 0;
    const parser = createDocumentParser(async () => (++calls === 1 ? unreadable : content("text")));
    const result = await parser.parse(await createPdf(MAX_VISION_PAGES + 1));
    expect(result).toMatchObject({
      indexedPageCount: MAX_VISION_PAGES - 1,
      skippedPageCount: 2,
      warnings: ["VISION_PAGE_LIMIT_REACHED", "UNREADABLE_PAGES"],
    });
  });

  it("falls back to usable native text past the cap", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < MAX_VISION_PAGES; i++) doc.addPage();
    const table = doc.addPage();
    for (let row = 0; row < 20; row++) {
      for (const [col, cell] of [`Grade ${row}`, "1,200 EUR", "14 days"].entries()) {
        table.drawText(cell, { x: 50 + col * 150, y: 750 - row * 25, size: 11, font });
      }
    }
    const parser = createDocumentParser(async () => content("text"));
    const result = await parser.parse(await doc.save());
    expect(result).toMatchObject({
      visionPageCount: MAX_VISION_PAGES,
      indexedPageCount: MAX_VISION_PAGES + 1,
      skippedPageCount: 0,
      warnings: ["VISION_PAGE_LIMIT_REACHED"],
    });
    const last = result.pages.at(-1);
    expect(last).toMatchObject({ pageNumber: MAX_VISION_PAGES + 1, extractionMethod: "native" });
    expect(last?.markdown).toContain("1,200 EUR");
  });

  it("shares one limit between documents", async () => {
    let running = 0;
    let peak = 0;
    const transcribe = async () => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return content("text");
    };
    const file = await createPdf(6);
    await Promise.all([1, 2].map(() => createDocumentParser(transcribe).parse(file)));
    expect(peak).toBe(MAX_CONCURRENT_VISION_CALLS);
  });

  it("stops paying for pages once one has failed", async () => {
    let calls = 0;
    const parser = createDocumentParser(async () => {
      calls++;
      throw new Error("provider down");
    });
    await expect(parser.parse(await createPdf(20))).rejects.toThrow("provider down");
    // Calls wait their turn, so once this one is done the failed document's are too.
    await parserAnswering(content("text")).parse(await createPdf(1));
    expect(calls).toBeLessThanOrEqual(MAX_CONCURRENT_VISION_CALLS);
  });
});

describe("splitting", () => {
  it("sends one page per call, without the pages it links to", async () => {
    const doc = await PDFDocument.create();
    const [first, second] = [doc.addPage(), doc.addPage()];
    const link = doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [0, 0, 100, 100],
      Dest: [second.ref, "Fit"],
    });
    first.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(link)]));

    const sent: Uint8Array[] = [];
    const parser = createDocumentParser(async (pdf) => {
      sent.push(pdf);
      return content("text");
    });
    await parser.parse(await doc.save());

    expect(sent).toHaveLength(2);
    for (const pdf of sent) expect(await countPageObjects(pdf)).toBe(1);
  });
});

it("fails a file that is not a PDF", async () => {
  await expect(parserAnswering().parse(Buffer.from("%PDF-broken"))).rejects.toMatchObject({
    code: "UNREADABLE_PDF",
  });
});

/** Every page in the file, including ones its page tree does not list. */
async function countPageObjects(pdf: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(pdf);
  const objects = doc.context.enumerateIndirectObjects();
  return objects.filter(([, object]) => object instanceof PDFPageLeaf).length;
}
