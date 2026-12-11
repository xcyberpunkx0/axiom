import type { ExtractionMethod, VersionWarning } from "@axiom/contracts";
import { ParseSpeeds, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { extractTextItems, getDocumentProxy } from "unpdf";
import type { PDFDocumentProxy } from "unpdf/pdfjs";
import { IngestionError } from "../shared/errors";
import { createLimiter } from "../shared/limiter";
import { cleanText, toMarkdownPages } from "./native-markdown";
import {
  findLetterheads,
  hasLargeImage,
  isTableLike,
  MIN_NATIVE_CHARS,
  needsVision,
  type PageImage,
  type PageSignals,
} from "./needs-vision";
import { readPageImages } from "./page-images";

export const MAX_VISION_PAGES = 60;
export const MAX_CONCURRENT_VISION_CALLS = 4;
/** pdfjs decodes images at 4 bytes per pixel; larger ones are left out. */
const MAX_IMAGE_PIXELS = 50_000_000;

export interface ParsedPage {
  pageNumber: number;
  markdown: string;
  extractionMethod: ExtractionMethod;
}

export interface ParsedDocument {
  /** Pages with content, in order. */
  pages: ParsedPage[];
  pageCount: number;
  indexedPageCount: number;
  visionPageCount: number;
  skippedPageCount: number;
  warnings: VersionWarning[];
}

export interface DocumentParser {
  /** Throws IngestionError when retrying cannot help. */
  parse(file: Uint8Array): Promise<ParsedDocument>;
}

export interface Transcript {
  status: "content" | "blank" | "unreadable";
  /** Only meaningful when the status is "content". */
  markdown: string;
}

/** Turns a one-page PDF into Markdown. */
export type TranscribePage = (pagePdf: Uint8Array) => Promise<Transcript>;

// One for the whole process, so parallel jobs share it.
const limitVision = createLimiter(MAX_CONCURRENT_VISION_CALLS);

export function createDocumentParser(transcribePage: TranscribePage): DocumentParser {
  return {
    async parse(file) {
      const { pages: native, letterheads } = await readNativePages(file);

      const wanted = native.filter((page) => page.needsVision);
      const visionPages = wanted.slice(0, MAX_VISION_PAGES).map((page) => page.pageNumber);
      const transcripts = await transcribePages(file, visionPages, transcribePage);

      const textless = native.filter(
        (page) => transcripts.get(page.pageNumber)?.status === "blank" && !hasText(page),
      );
      const scans = await findPagesWithLargeImage(file, textless, letterheads);

      const pages: ParsedPage[] = [];
      const warnings = new Set<VersionWarning>();
      if (wanted.length > MAX_VISION_PAGES) warnings.add("VISION_PAGE_LIMIT_REACHED");
      let skippedPageCount = 0;
      for (const page of native) {
        const { pageNumber, markdown } = page;
        const transcript = transcripts.get(pageNumber);
        if (transcript?.status === "content") {
          pages.push({ pageNumber, markdown: transcript.markdown, extractionMethod: "vision" });
        } else if (!transcript) {
          // Past the cap, a little text cannot stand in for the page.
          if (page.needsVision && page.nativeChars < MIN_NATIVE_CHARS) skippedPageCount++;
          else pages.push({ pageNumber, markdown, extractionMethod: "native" });
        } else if (hasText(page)) {
          // Also when called blank: the model plainly missed something.
          pages.push({ pageNumber, markdown, extractionMethod: "native" });
          warnings.add("PARTIALLY_UNREADABLE");
        } else if (transcript.status === "unreadable" || scans.has(pageNumber)) {
          skippedPageCount++;
          warnings.add("UNREADABLE_PAGES");
        }
      }

      const withContent = pages.filter((page) => page.markdown !== "");
      if (withContent.length === 0) throw new IngestionError("NO_CONTENT");
      return {
        pages: withContent,
        pageCount: native.length,
        indexedPageCount: withContent.length,
        visionPageCount: visionPages.length,
        skippedPageCount,
        warnings: [...warnings],
      };
    },
  };
}

interface NativePage {
  pageNumber: number;
  markdown: string;
  nativeChars: number;
  needsVision: boolean;
}

/** A stray dot or dash is not worth indexing. */
function hasText({ markdown }: NativePage): boolean {
  return /[\p{L}\p{N}]/u.test(markdown);
}

function readNativePages(
  file: Uint8Array,
): Promise<{ pages: NativePage[]; letterheads: Set<string> }> {
  return withPdf(file, async (pdf) => {
    const { items } = await extractTextItems(pdf);
    const markdown = toMarkdownPages(items);

    const signals: PageSignals[] = [];
    for (const [i, pageItems] of items.entries()) {
      const text = cleanText(pageItems.map((item) => item.str).join(""));
      const page = { nativeChars: text.length, tableLike: isTableLike(pageItems) };
      // Reading images is slow, so skip it where the text alone decides.
      const decided = needsVision({ ...page, images: [] }, new Set());
      signals.push({ ...page, images: decided ? [] : await readImages(pdf, i + 1) });
    }

    const letterheads = findLetterheads(
      signals.map((page) => page.images),
      signals.length,
    );
    const pages = signals.map((page, i) => ({
      pageNumber: i + 1,
      markdown: markdown[i] ?? "",
      nativeChars: page.nativeChars,
      needsVision: needsVision(page, letterheads),
    }));
    return { pages, letterheads };
  });
}

async function findPagesWithLargeImage(
  file: Uint8Array,
  pages: NativePage[],
  letterheads: Set<string>,
): Promise<Set<number>> {
  const found = new Set<number>();
  if (pages.length === 0) return found;
  await withPdf(file, async (pdf) => {
    for (const { pageNumber, nativeChars } of pages) {
      const images = await readImages(pdf, pageNumber);
      if (hasLargeImage({ nativeChars, images }, letterheads)) found.add(pageNumber);
    }
  });
  return found;
}

async function readImages(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageImage[]> {
  const page = await pdf.getPage(pageNumber);
  const images = await readPageImages(page);
  page.cleanup();
  return images;
}

async function withPdf<T>(
  file: Uint8Array,
  use: (pdf: PDFDocumentProxy) => Promise<T>,
): Promise<T> {
  try {
    // A copy, because pdfjs takes ownership (and Buffer.slice would not copy).
    const pdf = await getDocumentProxy(new Uint8Array(file), {
      maxImageSize: MAX_IMAGE_PIXELS,
      verbosity: 0, // Its warnings bypass our logger.
    });
    try {
      return await use(pdf);
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (err) {
    throw new IngestionError("UNREADABLE_PDF", { cause: err });
  }
}

async function transcribePages(
  file: Uint8Array,
  pageNumbers: number[],
  transcribePage: TranscribePage,
): Promise<Map<number, Transcript>> {
  if (pageNumbers.length === 0) return new Map();
  const source = await loadForSplitting(file);
  let failed = false;
  const entries = await Promise.all(
    pageNumbers.map((pageNumber) =>
      // Split inside the limiter: only four page files exist at a time.
      limitVision(async (): Promise<[number, Transcript]> => {
        // The job is already lost: don't pay for more pages.
        if (failed) return [pageNumber, { status: "blank", markdown: "" }];
        try {
          const { status, markdown } = await transcribePage(await extractPage(source, pageNumber));
          const text = cleanText(markdown);
          // Claiming content but returning none must not pass silently for a blank page.
          const isEmpty = status === "content" && text === "";
          return [pageNumber, { status: isEmpty ? "unreadable" : status, markdown: text }];
        } catch (err) {
          failed = true;
          throw err;
        }
      }),
    ),
  );
  return new Map(entries);
}

async function loadForSplitting(file: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(file, {
      ignoreEncryption: true, // Uploads are already checked for it.
      updateMetadata: false,
      parseSpeed: ParseSpeeds.Fast,
    });
    for (const page of doc.getPages()) {
      for (const ref of page.node.Annots()?.asArray() ?? []) {
        const annotation = doc.context.lookup(ref);
        if (annotation instanceof PDFDict) detachFromOtherPages(annotation);
      }
    }
    return doc;
  } catch (err) {
    throw new IngestionError("UNREADABLE_PDF", { cause: err });
  }
}

/** Links and popups point at other pages, which pdf-lib would copy into the one-page file. */
function detachFromOtherPages(annotation: PDFDict): void {
  for (const key of ["A", "AA", "Dest", "IRT", "P", "Popup"]) annotation.delete(PDFName.of(key));
}

async function extractPage(source: PDFDocument, pageNumber: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const [page] = await doc.copyPages(source, [pageNumber - 1]);
  if (page) doc.addPage(page);
  return doc.save();
}
