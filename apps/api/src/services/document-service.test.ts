import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import type { Transaction } from "../infrastructure/db";
import { createCaptureLogger, createPdf } from "../testing";
import { createUploadDocument, titleFromFilename, type UploadDeps } from "./document-service";

const USER = "00000000-0000-4000-8000-00000000000a";
const EXISTING = "00000000-0000-4000-8000-0000000000ee";
const db = {} as SupabaseClient;
const tx = {} as Transaction;

/** Fakes that record the order of side effects. "locked" values are what the transaction sees. */
function setup({
  duplicate = null as string | null,
  lockedDuplicate = null as string | null,
  count = 0 as number,
  lockedCount = count as number,
  failAt = "",
  removeFails = false,
} = {}) {
  const calls: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (name === failAt) throw new Error(`${name} failed`);
  };
  const documents = {
    findDuplicate: vi.fn<UploadDeps["documents"]["findDuplicate"]>(async () => duplicate),
    countDocuments: vi.fn<UploadDeps["documents"]["countDocuments"]>(async () => count),
    lockUploads: vi.fn<UploadDeps["documents"]["lockUploads"]>(async () => {
      step("lock");
      return { count: lockedCount, duplicateId: lockedDuplicate };
    }),
    insertDocument: vi.fn<UploadDeps["documents"]["insertDocument"]>(async () => step("insert")),
  };
  const storage = {
    upload: vi.fn<UploadDeps["storage"]["upload"]>(async () => step("store")),
    remove: vi.fn<UploadDeps["storage"]["remove"]>(async () => {
      step("remove");
      if (removeFails) throw new Error("remove failed");
    }),
  };
  const enqueueIngestion = vi.fn<UploadDeps["enqueueIngestion"]>(async () => step("enqueue"));
  const { logger, text } = createCaptureLogger();
  const upload = createUploadDocument({
    limits: { MAX_DOCUMENT_PAGES: 3, MAX_DOCUMENTS_PER_USER: 2 },
    documents,
    storage,
    enqueueIngestion,
    logger,
    transaction: async (fn) => {
      calls.push("begin");
      try {
        const result = await fn(tx);
        step("commit");
        return result;
      } catch (err) {
        calls.push("rollback");
        throw err;
      }
    },
  });
  const run = (file: Buffer, filename = "Policy.pdf") =>
    upload({ userId: USER, db, filename, file });
  return { run, calls, documents, storage, enqueueIngestion, logged: text };
}

describe("upload", () => {
  it("stores the file before opening the transaction", async () => {
    const { run, calls, documents, storage, enqueueIngestion } = setup();
    const file = await createPdf(3);
    const sha256 = createHash("sha256").update(file).digest("hex");
    const { documentId, created } = await run(file);

    expect(created).toBe(true);
    expect(calls).toEqual(["store", "begin", "lock", "insert", "enqueue", "commit"]);

    const inserted = documents.insertDocument.mock.calls[0]?.[1];
    expect(inserted).toEqual({
      documentId,
      versionId: expect.any(String),
      userId: USER,
      title: "Policy",
      storagePath: `${USER}/${documentId}/${inserted?.versionId}.pdf`,
      sha256,
      sizeBytes: file.length,
      pageCount: 3,
    });
    expect(storage.upload).toHaveBeenCalledWith(inserted?.storagePath, file);
    const identity = { userId: USER, title: "Policy", sha256 };
    expect(documents.findDuplicate).toHaveBeenCalledWith(db, identity);
    expect(documents.lockUploads).toHaveBeenCalledWith(tx, identity);
    expect(enqueueIngestion).toHaveBeenCalledWith(tx, {
      versionId: inserted?.versionId,
      userId: USER,
    });
  });

  it("returns a known duplicate without storing anything, even at the limit", async () => {
    const { run, calls } = setup({ duplicate: EXISTING, count: 2 });
    expect(await run(await createPdf())).toEqual({ documentId: EXISTING, created: false });
    expect(calls).toEqual([]);
  });

  it("rejects an upload over the limit without storing anything", async () => {
    const { run, calls } = setup({ count: 2 });
    await expect(run(await createPdf())).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(calls).toEqual([]);
  });

  it("accepts the last document within the limit", async () => {
    expect(await setup({ count: 1 }).run(await createPdf())).toMatchObject({ created: true });
  });

  it("a double-click returns the first upload's document and removes the second file", async () => {
    const { run, calls } = setup({ lockedDuplicate: EXISTING });
    expect(await run(await createPdf())).toEqual({ documentId: EXISTING, created: false });
    expect(calls).toEqual(["store", "begin", "lock", "commit", "remove"]);
  });

  it("a parallel upload that took the last place wins, and the file is removed", async () => {
    const { run, calls } = setup({ count: 1, lockedCount: 2 });
    await expect(run(await createPdf())).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(calls).toEqual(["store", "begin", "lock", "rollback", "remove"]);
  });

  it.each(["store", "lock", "insert", "enqueue", "commit"])(
    "removes exactly the file it stored when %s fails",
    async (failAt) => {
      const { run, calls, storage } = setup({ failAt });
      await expect(run(await createPdf())).rejects.toThrow(`${failAt} failed`);
      expect(calls.at(-1)).toBe("remove");
      expect(storage.remove).toHaveBeenCalledExactlyOnceWith(storage.upload.mock.calls[0]?.[0]);
    },
  );

  it("a failed cleanup is logged and does not change the result", async () => {
    const limited = setup({ lockedCount: 2, removeFails: true });
    await expect(limited.run(await createPdf())).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(limited.logged()).toContain("could not remove an unused upload");

    const doubled = setup({ lockedDuplicate: EXISTING, removeFails: true });
    expect(await doubled.run(await createPdf())).toEqual({ documentId: EXISTING, created: false });
    expect(doubled.storage.remove).toHaveBeenCalledOnce();
  });

  async function encryptedPdf() {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard" }));
    return Buffer.from(await doc.save());
  }

  it.each([
    ["a file that is not a PDF", "UNSUPPORTED_FILE", /not a PDF/, () => Buffer.from("PK zip")],
    ["a damaged PDF", "UNSUPPORTED_FILE", /damaged/, () => Buffer.from("%PDF-1.7\n")],
    ["a password-protected PDF", "UNSUPPORTED_FILE", /password-protected/, encryptedPdf],
    ["a PDF over the page limit", "LIMIT_EXCEEDED", /4 pages/, () => createPdf(4)],
  ])("rejects %s before touching the database", async (_name, code, message, file) => {
    const { run, calls, documents } = setup();
    await expect(run(await file())).rejects.toMatchObject({
      code,
      message: expect.stringMatching(message),
    });
    expect(calls).toEqual([]);
    expect(documents.findDuplicate).not.toHaveBeenCalled();
  });
});

describe("titleFromFilename", () => {
  it.each([
    ["Policy.pdf", "Policy"],
    ["REPORT.PDF", "REPORT"],
    ["v1.2 final.pdf", "v1.2 final"],
    ["  spaced .pdf ", "spaced"],
    ["no-extension", "no-extension"],
    [".pdf", "Untitled"],
    ["", "Untitled"],
    ["nul\u0000byte\n.pdf", "nulbyte"],
    ["re\u0301sume\u0301.pdf", "r\u00e9sum\u00e9"],
    ["a".repeat(300) + ".pdf", "a".repeat(255)],
    ["a".repeat(254) + "\u{1F600}.pdf", "a".repeat(254)],
  ])("%j", (filename, title) => {
    expect(titleFromFilename(filename)).toBe(title);
  });
});
