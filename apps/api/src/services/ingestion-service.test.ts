import { describe, expect, it, vi } from "vitest";
import type { Transaction } from "../infrastructure/db";
import type { ParsedDocument } from "../infrastructure/document-parser";
import { VersionGoneError } from "../repositories/ingestion-repository";
import { IngestionError, RetryableError } from "../shared/errors";
import { createCaptureLogger, createPdf } from "../testing";
import { createIngestion, type IngestionDeps } from "./ingestion-service";

const VERSION = "00000000-0000-4000-8000-0000000000aa";
const DOCUMENT = "00000000-0000-4000-8000-0000000000dd";
const JOB = { versionId: VERSION };
const tx = {} as Transaction;

const parsed: ParsedDocument = {
  pages: [
    { pageNumber: 1, markdown: "SECRET leave policy.", extractionMethod: "native" },
    { pageNumber: 2, markdown: "SECRET travel policy.", extractionMethod: "vision" },
  ],
  pageCount: 2,
  indexedPageCount: 2,
  visionPageCount: 1,
  skippedPageCount: 0,
  warnings: [],
};

/** Fakes that record the order of side effects; `failAt` makes one of them throw `error`. */
function setup({
  failAt = "",
  error = new Error("SECRET") as Error,
  oldPath = null as string | null,
  document = parsed,
} = {}) {
  const calls: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (name === failAt) throw error;
  };
  const versions = {
    startStage: vi.fn<IngestionDeps["versions"]["startStage"]>(async (_tx, _id, stage) => {
      step(stage);
      return { documentId: DOCUMENT, storagePath: "user/doc/version.pdf", title: "Policy" };
    }),
    saveChunks: vi.fn<IngestionDeps["versions"]["saveChunks"]>(async () => step("save")),
    activateVersion: vi.fn<IngestionDeps["versions"]["activateVersion"]>(async () => {
      step("activate");
      return oldPath;
    }),
    markFailed: vi.fn<IngestionDeps["versions"]["markFailed"]>(async () => {
      step("mark failed");
      return true;
    }),
  };
  const download = vi.fn<IngestionDeps["storage"]["download"]>(async () => {
    step("download");
    return createPdf(2);
  });
  const embed = vi.fn<IngestionDeps["embedder"]["embed"]>(async (texts) => {
    step("embed");
    return texts.map((_, i) => [i]);
  });
  const enqueueFileRemoval = vi.fn<IngestionDeps["enqueueFileRemoval"]>(async () =>
    step("enqueue removal"),
  );
  const { logger, text } = createCaptureLogger();
  const ingestion = createIngestion({
    limits: { MAX_DOCUMENT_PAGES: 3 },
    versions,
    storage: { download },
    parser: {
      parse: async () => {
        step("parse");
        return document;
      },
    },
    embedder: { embed },
    enqueueFileRemoval,
    logger,
    transaction: async (fn) => {
      calls.push("begin");
      const result = await fn(tx);
      step("commit");
      return result;
    },
  });
  return { ...ingestion, calls, versions, download, embed, enqueueFileRemoval, logged: text };
}

describe("ingest", () => {
  it("runs every stage in order", async () => {
    const { ingest, calls, versions, download, embed } = setup();
    await ingest(JOB);
    expect(calls.filter((call) => call !== "begin" && call !== "commit")).toEqual([
      "parsing",
      "download",
      "parse",
      "embedding",
      "embed",
      "save",
      "activate",
    ]);
    expect(download).toHaveBeenCalledWith("user/doc/version.pdf");
    const [, versionId, chunks, stats] = versions.saveChunks.mock.calls[0] ?? [];
    expect(versionId).toBe(VERSION);
    // Each chunk carries the vector of its own embedding text.
    expect(chunks?.map(({ content, embedding }) => [content, embedding])).toEqual([
      ["SECRET leave policy.", [0]],
      ["SECRET travel policy.", [1]],
    ]);
    expect(embed).toHaveBeenCalledWith(chunks?.map((chunk) => chunk.embeddingText));
    expect(stats).toEqual({
      pageCount: 2,
      indexedPageCount: 2,
      visionPageCount: 1,
      skippedPageCount: 0,
      warnings: [],
    });
  });

  it("queues the replaced file for removal in the activating transaction", async () => {
    const { ingest, calls, enqueueFileRemoval } = setup({ oldPath: "user/doc/old.pdf" });
    await ingest(JOB);
    expect(calls.slice(-4)).toEqual(["begin", "activate", "enqueue removal", "commit"]);
    expect(enqueueFileRemoval).toHaveBeenCalledWith(tx, "user/doc/old.pdf");
  });

  it("logs no document text", async () => {
    const { ingest, logged } = setup();
    await ingest(JOB);
    expect(logged()).toContain("version ready");
    expect(logged()).not.toContain("SECRET");
  });

  it.each(["parsing", "embedding", "save", "activate"])(
    "ends without a retry when the version is gone at: %s",
    async (failAt) => {
      const { ingest, versions, logged } = setup({ failAt, error: new VersionGoneError() });
      await expect(ingest(JOB)).resolves.toBeUndefined();
      expect(versions.markFailed).not.toHaveBeenCalled();
      expect(logged()).toContain("nothing to ingest");
    },
  );

  it("does no work for a version that is already finished", async () => {
    const { ingest, download } = setup({ failAt: "parsing", error: new VersionGoneError() });
    await ingest(JOB);
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    ["parse", "UNREADABLE_PDF"],
    ["parse", "NO_CONTENT"],
    ["parse", "VISION_REFUSED"],
    ["embed", "AI_REQUEST_REJECTED"],
  ] as const)("fails for good, without a retry, at %s: %s", async (failAt, code) => {
    const { ingest, versions } = setup({ failAt, error: new IngestionError(code) });
    await expect(ingest(JOB)).resolves.toBeUndefined();
    expect(versions.markFailed).toHaveBeenCalledExactlyOnceWith(tx, VERSION, code);
    expect(versions.activateVersion).not.toHaveBeenCalled();
  });

  it.each([
    ["a file that is not a PDF", async () => Buffer.from("hello"), "UNREADABLE_PDF"],
    [
      "an encrypted file",
      async () => Buffer.from("%PDF-1.7\ntrailer\n<</Encrypt 9 0 R>>\n"),
      "ENCRYPTED_PDF",
    ],
    ["too many pages", () => createPdf(4), "TOO_MANY_PAGES"],
  ])("fails for good on %s", async (_name, file, code) => {
    const { ingest, download, versions, calls } = setup();
    download.mockImplementation(file);
    await ingest(JOB);
    expect(versions.markFailed).toHaveBeenCalledExactlyOnceWith(tx, VERSION, code);
    expect(calls).not.toContain("parse");
  });

  it("fails for good when there is no text to index", async () => {
    const { ingest, versions, embed } = setup({ document: { ...parsed, pages: [] } });
    await ingest(JOB);
    expect(versions.markFailed).toHaveBeenCalledExactlyOnceWith(tx, VERSION, "NO_CONTENT");
    expect(embed).not.toHaveBeenCalled();
  });

  it.each([
    ["download", new RetryableError("STORAGE_UNAVAILABLE"), "STORAGE_UNAVAILABLE"],
    ["embed", new RetryableError("AI_UNAVAILABLE"), "AI_UNAVAILABLE"],
    ["save", new Error("SECRET database error"), "INTERNAL"],
    ["commit", new Error("SECRET connection lost"), "INTERNAL"],
    ["parse", Object.assign(new Error("SECRET"), { detail: "SECRET" }), "INTERNAL"],
  ])("retries after a failure at %s, revealing only a code", async (failAt, error, code) => {
    const { ingest, versions, logged } = setup({ failAt, error });
    const thrown: unknown = await ingest(JOB).catch((err: unknown) => err);
    expect(thrown).toMatchObject({ name: "RetryableError", code, message: code });
    expect((thrown as Error).cause).toBeUndefined();
    expect(JSON.stringify(thrown) + String((thrown as Error).stack)).not.toContain("SECRET");
    // error_code is only for versions that have failed, and this one has not.
    expect(versions.markFailed).not.toHaveBeenCalled();
    expect(logged()).toContain(code);
    expect(logged()).not.toContain("SECRET");
  });

  it("keeps a multi-line error message out of the logged stack", async () => {
    const error = new Error("first line\n    at SECRET second line");
    const { ingest, logged } = setup({ failAt: "parse", error });
    await expect(ingest(JOB)).rejects.toThrow("INTERNAL");
    expect(logged()).toContain("ingestion-service.test.ts");
    expect(logged()).not.toContain("SECRET");
  });

  it("retries when marking the version failed does not work", async () => {
    const { ingest, versions, download } = setup({ failAt: "mark failed" });
    download.mockImplementation(async () => Buffer.from("hello"));
    await expect(ingest(JOB)).rejects.toMatchObject({ code: "INTERNAL" });
    expect(versions.markFailed).toHaveBeenCalledOnce();
  });

  it("rejects a job without a version id", async () => {
    const { ingest, calls } = setup();
    await expect(ingest({ versionId: "nope" })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("giveUp", () => {
  it.each([
    [
      "the code of the last attempt",
      { name: "RetryableError", code: "AI_UNAVAILABLE" },
      "AI_UNAVAILABLE",
    ],
    ["a crash", null, "INTERNAL"],
    ["a time limit", { message: "handler execution exceeded 14400s" }, "INTERNAL"],
    ["a code we don't know", { code: "SECRET" }, "INTERNAL"],
  ])("marks the version failed: %s", async (_name, output, code) => {
    const { giveUp, versions } = setup();
    await giveUp(JOB, output);
    expect(versions.markFailed).toHaveBeenCalledExactlyOnceWith(tx, VERSION, code);
  });

  it("retries when the database is unavailable", async () => {
    const { giveUp } = setup({ failAt: "mark failed" });
    await expect(giveUp(JOB, null)).rejects.toMatchObject({ code: "INTERNAL" });
  });
});
