import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { createLimiter } from "../shared/limiter";

export type PdfInspection =
  | { kind: "ok"; pageCount: number }
  | { kind: "not-pdf" }
  | { kind: "encrypted" }
  | { kind: "unreadable" };

const MAGIC = Buffer.from("%PDF-");

// Process-wide. A hostile PDF can cost hundreds of MB to parse (docs/development.md).
const limitParsing = createLimiter(2);

/** Decides from the bytes alone: the file name and MIME type are the client's claims. */
export async function inspectPdf(file: Buffer): Promise<PdfInspection> {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) return { kind: "not-pdf" };
  return limitParsing(() => parse(file));
}

async function parse(file: Buffer): Promise<PdfInspection> {
  try {
    const doc = await PDFDocument.load(file, {
      // Otherwise it throws an EncryptedPDFError that `instanceof` fails to recognise.
      ignoreEncryption: true,
      updateMetadata: false,
      // The default yields so often that a hostile 2 MB file took 13 s.
      parseSpeed: ParseSpeeds.Fast,
    });
    if (doc.isEncrypted) return { kind: "encrypted" };
    const pageCount = doc.getPageCount();
    if (pageCount > 0) return { kind: "ok", pageCount };
  } catch {
    // Encryption can hide the objects the parser needs, but its marker is always plain text.
    if (file.includes("/Encrypt")) return { kind: "encrypted" };
  }
  return { kind: "unreadable" };
}
