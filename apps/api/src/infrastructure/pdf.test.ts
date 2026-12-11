import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { createPdf } from "../testing";
import { inspectPdf } from "./pdf";

describe("inspectPdf", () => {
  it("counts the pages", async () => {
    expect(await inspectPdf(await createPdf(3))).toEqual({ kind: "ok", pageCount: 3 });
  });

  it.each([
    ["an empty file", ""],
    ["another format", "PK\u0003\u0004 not a pdf"],
    ["a marker that is not at the start", "hello %PDF-1.7"],
  ])("rejects %s as not a PDF", async (_name, content) => {
    expect(await inspectPdf(Buffer.from(content))).toEqual({ kind: "not-pdf" });
  });

  it("parses at most two files at once", async () => {
    const load = PDFDocument.load.bind(PDFDocument);
    let running = 0;
    let peak = 0;
    const spy = vi.spyOn(PDFDocument, "load").mockImplementation(async (...args) => {
      peak = Math.max(peak, ++running);
      const doc = await load(...args);
      running--;
      return doc;
    });
    const file = await createPdf();
    await Promise.all(Array.from({ length: 5 }, () => inspectPdf(file)));
    spy.mockRestore();
    expect(peak).toBe(2);
  });

  it("detects encryption", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard" }));
    const file = Buffer.from(await doc.save());
    expect(await inspectPdf(file)).toEqual({ kind: "encrypted" });
  });

  it("detects encryption when the parser cannot read the rest of the file", async () => {
    const file = Buffer.from("%PDF-1.7\ntrailer\n<</Encrypt 9 0 R>>\n");
    expect(await inspectPdf(file)).toEqual({ kind: "encrypted" });
  });

  it.each([
    ["only a header", "%PDF-1.7\n"],
    [
      "no pages",
      "%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\ntrailer\n<</Root 1 0 R>>\n",
    ],
    [
      "a page tree that contains itself",
      "%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[2 0 R]/Count 1>>\nendobj\ntrailer\n<</Root 1 0 R>>\n",
    ],
  ])("reports a PDF with %s as unreadable", async (_name, content) => {
    expect(await inspectPdf(Buffer.from(content))).toEqual({ kind: "unreadable" });
  });
});
