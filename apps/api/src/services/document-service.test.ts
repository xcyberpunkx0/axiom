import { createHash } from "node:crypto";
import type { DocumentStatus } from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import type { Transaction } from "../infrastructure/db";
import { createCaptureLogger, createPdf } from "../testing";
import { createDocumentService, titleFromFilename, type DocumentDeps } from "./document-service";

type ActiveFile = Awaited<ReturnType<DocumentDeps["documents"]["findActiveFile"]>>;

const USER = "00000000-0000-4000-8000-00000000000a";
const EXISTING = "00000000-0000-4000-8000-0000000000ee";
const DOCUMENT = "00000000-0000-4000-8000-0000000000dd";
const VERSION = "00000000-0000-4000-8000-0000000000bb";
const db = {} as SupabaseClient;
const tx = {} as Transaction;

async function encryptedPdf() {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard" }));
  return Buffer.from(await doc.save());
}

const BAD_FILES: [string, string, RegExp, () => Buffer | Promise<Buffer>][] = [
  ["a file that is not a PDF", "UNSUPPORTED_FILE", /not a PDF/, () => Buffer.from("PK zip")],
  ["a damaged PDF", "UNSUPPORTED_FILE", /damaged/, () => Buffer.from("%PDF-1.7\n")],
  ["a password-protected PDF", "UNSUPPORTED_FILE", /password-protected/, encryptedPdf],
  ["a PDF over the page limit", "LIMIT_EXCEEDED", /4 pages/, () => createPdf(4)],
];

/** Fakes that record the order of side effects. "locked" values are what the transaction sees. */
function setup({
  duplicate = null as string | null,
  lockedDuplicate = null as string | null,
  count = 0 as number,
  lockedCount = count as number,
  status = "ready" as DocumentStatus | null,
  failedVersion = VERSION as string | null,
  failedPaths = [] as string[],
  file = { kind: "found", path: "v1.pdf" } as ActiveFile,
  failAt = "",
  removeFails = false,
} = {}) {
  const calls: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (name === failAt) throw new Error(`${name} failed`);
  };
  const documents = {
    findDuplicate: vi.fn<DocumentDeps["documents"]["findDuplicate"]>(async () => duplicate),
    countDocuments: vi.fn<DocumentDeps["documents"]["countDocuments"]>(async () => count),
    lockUploads: vi.fn<DocumentDeps["documents"]["lockUploads"]>(async () => {
      step("lock");
      return { count: lockedCount, duplicateId: lockedDuplicate };
    }),
    insertDocument: vi.fn<DocumentDeps["documents"]["insertDocument"]>(async () => step("insert")),
    lockDocument: vi.fn<DocumentDeps["documents"]["lockDocument"]>(async () => {
      step("lock");
      return status;
    }),
    insertVersion: vi.fn<DocumentDeps["documents"]["insertVersion"]>(async () => step("insert")),
    deleteFailedVersions: vi.fn<DocumentDeps["documents"]["deleteFailedVersions"]>(async () => {
      step("delete failed");
      return failedPaths;
    }),
    requeueFailedVersion: vi.fn<DocumentDeps["documents"]["requeueFailedVersion"]>(async () => {
      step("requeue");
      return failedVersion;
    }),
    deleteDocument: vi.fn<DocumentDeps["documents"]["deleteDocument"]>(async () => {
      step("delete");
      return ["v1.pdf", "v2.pdf"];
    }),
    findActiveFile: vi.fn<DocumentDeps["documents"]["findActiveFile"]>(async () => file),
    markPending: vi.fn<DocumentDeps["documents"]["markPending"]>(async () => step("mark")),
  };
  const storage = {
    upload: vi.fn<DocumentDeps["storage"]["upload"]>(async () => step("store")),
    remove: vi.fn<DocumentDeps["storage"]["remove"]>(async () => {
      step("remove");
      if (removeFails) throw new Error("remove failed");
    }),
    signedUrl: vi.fn<DocumentDeps["storage"]["signedUrl"]>(
      async (path) => `https://files/${path}?token=t`,
    ),
  };
  const enqueueIngestion = vi.fn<DocumentDeps["enqueueIngestion"]>(async () => step("enqueue"));
  const enqueueFileRemoval = vi.fn<DocumentDeps["enqueueFileRemoval"]>(async () =>
    step("enqueue removal"),
  );
  const { logger, text } = createCaptureLogger();
  const service = createDocumentService({
    limits: { MAX_DOCUMENT_PAGES: 3, MAX_DOCUMENTS_PER_USER: 2 },
    documents,
    storage,
    enqueueIngestion,
    enqueueFileRemoval,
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
    service.upload({ userId: USER, db, filename, file });
  const replace = (file: Buffer) => service.replace({ userId: USER, documentId: DOCUMENT, file });
  const retry = () => service.retry({ userId: USER, documentId: DOCUMENT });
  const remove = () => service.remove({ userId: USER, documentId: DOCUMENT });
  const fileUrl = (page: number) =>
    service.fileUrl({ userId: USER, documentId: DOCUMENT, versionId: VERSION, db, page });
  return {
    run,
    replace,
    retry,
    remove,
    fileUrl,
    calls,
    documents,
    storage,
    enqueueIngestion,
    enqueueFileRemoval,
    logged: text,
  };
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

  it.each(BAD_FILES)("rejects %s before touching the database", async (_n, code, message, file) => {
    const { run, calls, documents } = setup();
    await expect(run(await file())).rejects.toMatchObject({
      code,
      message: expect.stringMatching(message),
    });
    expect(calls).toEqual([]);
    expect(documents.findDuplicate).not.toHaveBeenCalled();
  });
});

describe("replace", () => {
  it.each<DocumentStatus>(["ready", "failed", "update_failed"])(
    "stores the file first, then adds and queues the version (%s document)",
    async (status) => {
      const t = setup({ status });
      const file = await createPdf(3);
      await t.replace(file);

      expect(t.calls).toEqual([
        "store",
        "begin",
        "lock",
        "insert",
        "delete failed",
        "mark",
        "enqueue",
        "commit",
      ]);
      const owner = { userId: USER, documentId: DOCUMENT };
      expect(t.documents.lockDocument).toHaveBeenCalledWith(tx, owner);
      const inserted = t.documents.insertVersion.mock.calls[0]?.[1];
      expect(inserted).toEqual({
        ...owner,
        versionId: expect.any(String),
        storagePath: `${USER}/${DOCUMENT}/${inserted?.versionId}.pdf`,
        sha256: createHash("sha256").update(file).digest("hex"),
        sizeBytes: file.length,
        pageCount: 3,
      });
      expect(t.storage.upload).toHaveBeenCalledWith(inserted?.storagePath, file);
      expect(t.documents.markPending).toHaveBeenCalledWith(tx, owner);
      expect(t.enqueueIngestion).toHaveBeenCalledWith(tx, {
        versionId: inserted?.versionId,
        userId: USER,
      });
    },
  );

  it("removes the files of versions that never worked", async () => {
    const { replace, calls, enqueueFileRemoval } = setup({ failedPaths: ["old.pdf"] });
    await replace(await createPdf());
    expect(calls.slice(-4)).toEqual(["enqueue removal", "mark", "enqueue", "commit"]);
    expect(enqueueFileRemoval).toHaveBeenCalledExactlyOnceWith(tx, ["old.pdf"]);
  });

  it.each<[DocumentStatus | null, string]>([
    ["processing", "CONFLICT"],
    ["updating", "CONFLICT"],
    // Someone else's document, or one deleted during the upload.
    [null, "NOT_FOUND"],
  ])("a %s document is left alone, and the file is removed", async (status, code) => {
    const { replace, calls } = setup({ status });
    await expect(replace(await createPdf())).rejects.toMatchObject({ code });
    expect(calls).toEqual(["store", "begin", "lock", "rollback", "remove"]);
  });

  it.each(["store", "insert", "delete failed", "mark", "enqueue", "commit"])(
    "removes the file it stored when %s fails",
    async (failAt) => {
      const { replace, calls, storage } = setup({ failAt });
      await expect(replace(await createPdf())).rejects.toThrow(`${failAt} failed`);
      expect(calls.at(-1)).toBe("remove");
      expect(storage.remove).toHaveBeenCalledExactlyOnceWith(storage.upload.mock.calls[0]?.[0]);
    },
  );

  it.each(BAD_FILES)("rejects %s before storing anything", async (_name, code, message, file) => {
    const { replace, calls } = setup();
    await expect(replace(await file())).rejects.toMatchObject({
      code,
      message: expect.stringMatching(message),
    });
    expect(calls).toEqual([]);
  });
});

describe("retry", () => {
  it.each<DocumentStatus>(["failed", "update_failed"])(
    "queues the failed version of a %s document again",
    async (status) => {
      const t = setup({ status });
      await t.retry();

      expect(t.calls).toEqual(["begin", "lock", "requeue", "mark", "enqueue", "commit"]);
      const owner = { userId: USER, documentId: DOCUMENT };
      expect(t.documents.lockDocument).toHaveBeenCalledWith(tx, owner);
      expect(t.documents.requeueFailedVersion).toHaveBeenCalledWith(tx, owner);
      expect(t.documents.markPending).toHaveBeenCalledWith(tx, owner);
      expect(t.enqueueIngestion).toHaveBeenCalledWith(tx, { versionId: VERSION, userId: USER });
    },
  );

  it.each<[DocumentStatus | null, string]>([
    ["ready", "CONFLICT"],
    ["processing", "CONFLICT"],
    ["updating", "CONFLICT"],
    [null, "NOT_FOUND"],
  ])("a %s document is left alone", async (status, code) => {
    const { retry, calls } = setup({ status });
    await expect(retry()).rejects.toMatchObject({ code });
    expect(calls).toEqual(["begin", "lock", "rollback"]);
  });

  it("refuses when the newest version did not fail", async () => {
    const { retry, calls } = setup({ status: "failed", failedVersion: null });
    await expect(retry()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(calls).toEqual(["begin", "lock", "requeue", "rollback"]);
  });
});

describe("remove", () => {
  it.each<DocumentStatus>(["ready", "processing", "updating", "failed", "update_failed"])(
    "deletes a %s document and queues all its files for removal",
    async (status) => {
      const t = setup({ status });
      await t.remove();

      expect(t.calls).toEqual(["begin", "lock", "delete", "enqueue removal", "commit"]);
      const owner = { userId: USER, documentId: DOCUMENT };
      expect(t.documents.lockDocument).toHaveBeenCalledWith(tx, owner);
      expect(t.documents.deleteDocument).toHaveBeenCalledWith(tx, owner);
      expect(t.enqueueFileRemoval).toHaveBeenCalledExactlyOnceWith(tx, ["v1.pdf", "v2.pdf"]);
    },
  );

  it("reports someone else's document, or a deleted one, as not found", async () => {
    const { remove, calls } = setup({ status: null });
    await expect(remove()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls).toEqual(["begin", "lock", "rollback"]);
  });

  it.each(["delete", "enqueue removal", "commit"])(
    "touches no file when %s fails",
    async (failAt) => {
      const { remove, calls, storage } = setup({ failAt });
      await expect(remove()).rejects.toThrow(`${failAt} failed`);
      expect(calls.at(-1)).toBe("rollback");
      expect(storage.remove).not.toHaveBeenCalled();
    },
  );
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

describe("fileUrl", () => {
  it("links to the page of the active version for five minutes", async () => {
    const { fileUrl, documents, storage } = setup();
    await expect(fileUrl(7)).resolves.toBe("https://files/v1.pdf?token=t#page=7");
    expect(documents.findActiveFile).toHaveBeenCalledWith(db, {
      userId: USER,
      documentId: DOCUMENT,
      versionId: VERSION,
    });
    expect(storage.signedUrl).toHaveBeenCalledWith("v1.pdf", 300);
  });

  it.each<[string, ActiveFile]>([
    ["NOT_FOUND", { kind: "no-document" }],
    ["SOURCE_REPLACED", { kind: "not-active" }],
  ])("signs nothing: %s", async (code, file) => {
    const { fileUrl, storage } = setup({ file });
    await expect(fileUrl(1)).rejects.toMatchObject({ code });
    expect(storage.signedUrl).not.toHaveBeenCalled();
  });
});
