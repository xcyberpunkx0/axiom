import { degrees, PDFDocument, type PDFPage } from "pdf-lib";
import { getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import { readPageImages } from "./page-images";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function readImages(doc: PDFDocument) {
  const pdf = await getDocumentProxy(await doc.save());
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) pages.push(await readPageImages(await pdf.getPage(n)));
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** The images drawn on one 100 x 100 page. */
async function imagesOn(draw: (page: PDFPage, doc: PDFDocument) => unknown) {
  const doc = await PDFDocument.create();
  await draw(doc.addPage([100, 100]), doc);
  const [images = []] = await readImages(doc);
  return images;
}

describe("readPageImages", () => {
  it("measures the drawn size, not the pixel size", async () => {
    const images = await imagesOn(async (page, doc) =>
      page.drawImage(await doc.embedPng(PNG), { x: 10, y: 10, width: 50, height: 40 }),
    );
    expect(images.map((image) => image.share)).toEqual([expect.closeTo(0.2)]);
  });

  it("measures a rotated image", async () => {
    const size = { x: 50, y: 10, width: 50, height: 40, rotate: degrees(45) };
    const images = await imagesOn(async (page, doc) =>
      page.drawImage(await doc.embedPng(PNG), size),
    );
    expect(images.map((image) => image.share)).toEqual([expect.closeTo(0.2)]);
  });

  it("measures an image inside a scaled form, and one drawn after it", async () => {
    const inner = await PDFDocument.create();
    const innerImage = await inner.embedPng(PNG);
    inner.addPage([100, 100]).drawImage(innerImage, { x: 0, y: 0, width: 80, height: 80 });

    const images = await imagesOn(async (page, doc) => {
      const loaded = await PDFDocument.load(await inner.save());
      const form = await doc.embedPage(loaded.getPage(0), undefined, [0.5, 0, 0, 0.5, 0, 0]);
      page.drawPage(form, { xScale: 1, yScale: 1 });
      page.drawImage(await doc.embedPng(PNG), { x: 0, y: 0, width: 30, height: 10 });
    });
    const shares = images.map((image) => image.share);
    expect(shares).toEqual([expect.closeTo(0.16), expect.closeTo(0.03)]);
  });

  it("recognises the same image on different pages", async () => {
    const doc = await PDFDocument.create();
    const logo = await doc.embedPng(PNG);
    const figure = await doc.embedPng(PNG);
    for (const image of [logo, logo, figure]) {
      doc.addPage([100, 100]).drawImage(image, { x: 0, y: 0, width: 10, height: 10 });
    }
    const [first, second, third] = (await readImages(doc)).map((images) => images[0]?.id);
    expect(first).toEqual(expect.any(String));
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("finds nothing on a page without images", async () => {
    expect(await imagesOn((page) => page.drawSquare({ size: 90 }))).toEqual([]);
  });
});
