import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PgBoss } from "pg-boss";
import type { Env } from "../config/env";
import { withTransaction, type Pool, type Transaction } from "../infrastructure/db";
import { inspectPdf } from "../infrastructure/pdf";
import { enqueue, QUEUES } from "../infrastructure/queue";
import * as documentRepository from "../repositories/document-repository";
import { createFileStorage, type FileStorage } from "../repositories/file-storage";
import { AppError } from "../shared/errors";
import type { Logger } from "../shared/logger";

const MAX_TITLE_LENGTH = 255;
const FILE_URL_SECONDS = 5 * 60;

export interface UploadInput {
  /** From the verified JWT. */
  userId: string;
  /** The caller's own client, so the duplicate check runs under RLS. */
  db: SupabaseClient;
  filename: string;
  file: Buffer;
}

export interface ReplaceInput extends documentRepository.OwnedDocument {
  file: Buffer;
}

export interface FileUrlInput extends documentRepository.OwnedDocument {
  /** The version the caller's citation is from. */
  versionId: string;
  /** The caller's own client, so the ownership check runs under RLS. */
  db: SupabaseClient;
  page: number;
}

/** Every `userId` here comes from the verified JWT. */
export interface DocumentService {
  /** `created: false` means the user already has this document, or it is being processed. */
  upload(input: UploadInput): Promise<{ documentId: string; created: boolean }>;
  /** Adds a version. The document leaves search until that version is ready. */
  replace(input: ReplaceInput): Promise<void>;
  /** Processes a failed version again. */
  retry(owner: documentRepository.OwnedDocument): Promise<void>;
  /** Deletes the document now, and its files soon after. */
  remove(owner: documentRepository.OwnedDocument): Promise<void>;
  /** A short-lived link to that version's PDF, open at the page. Fails once it has been replaced. */
  fileUrl(input: FileUrlInput): Promise<string>;
}

export interface DocumentDeps {
  limits: Pick<Env, "MAX_DOCUMENT_PAGES" | "MAX_DOCUMENTS_PER_USER">;
  documents: Pick<
    typeof documentRepository,
    | "findDuplicate"
    | "countDocuments"
    | "lockUploads"
    | "insertDocument"
    | "lockDocument"
    | "insertVersion"
    | "deleteFailedVersions"
    | "requeueFailedVersion"
    | "deleteDocument"
    | "findActiveFile"
    | "markPending"
  >;
  storage: Pick<FileStorage, "upload" | "remove" | "signedUrl">;
  transaction: <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>;
  enqueueIngestion: (
    tx: Transaction,
    job: { versionId: string; userId: string },
  ) => Promise<unknown>;
  enqueueFileRemoval: (tx: Transaction, paths: string[]) => Promise<unknown>;
  logger: Pick<Logger, "warn">;
}

export function titleFromFilename(filename: string): string {
  const title = filename
    // macOS sends decomposed accents; the same name must give the same title.
    .normalize("NFC")
    // Postgres rejects NUL, and no control character belongs in a title.
    .replace(/\p{Cc}/gu, "")
    .trim()
    .replace(/\.pdf$/i, "")
    .slice(0, MAX_TITLE_LENGTH)
    // The cut can leave half an emoji, which is not valid UTF-8.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
  return title || "Untitled";
}

async function checkPdf(file: Buffer, maxPages: number): Promise<{ pageCount: number }> {
  const pdf = await inspectPdf(file);
  switch (pdf.kind) {
    case "not-pdf":
      throw AppError.unsupportedFile("This file is not a PDF.");
    case "encrypted":
      throw AppError.unsupportedFile(
        "This PDF is password-protected. Remove the protection and upload it again.",
      );
    case "unreadable":
      throw AppError.unsupportedFile("This PDF is damaged and can't be read.");
  }
  if (pdf.pageCount > maxPages) {
    throw AppError.limitExceeded(
      `This PDF has ${pdf.pageCount} pages. The limit is ${maxPages} pages.`,
    );
  }
  return pdf;
}

const stillProcessing = () =>
  AppError.conflict("This document is still being processed. Try again when it has finished.");

const nothingToRetry = () =>
  AppError.conflict("Only a document that could not be processed can be retried.");

export function createDocumentService(deps: DocumentDeps): DocumentService {
  const { limits, documents, storage, transaction, enqueueIngestion, logger } = deps;

  function assertRoomFor(count: number) {
    if (count >= limits.MAX_DOCUMENTS_PER_USER) {
      throw AppError.limitExceeded(
        `You have reached the limit of ${limits.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload another.`,
      );
    }
  }

  async function describeVersion(userId: string, documentId: string, file: Buffer) {
    const { pageCount } = await checkPdf(file, limits.MAX_DOCUMENT_PAGES);
    const versionId = randomUUID();
    return {
      userId,
      documentId,
      versionId,
      storagePath: `${userId}/${documentId}/${versionId}.pdf`,
      sha256: createHash("sha256").update(file).digest("hex"),
      sizeBytes: file.length,
      pageCount,
    };
  }

  /** Stores the file, then commits. The file stays only if `commit` returns true. */
  async function storeThenCommit(
    { documentId, versionId, storagePath }: documentRepository.NewVersion,
    file: Buffer,
    commit: (tx: Transaction) => Promise<boolean>,
  ): Promise<void> {
    let kept = false;
    try {
      // Before the transaction, so a slow upload never holds a database
      // connection. A crash from here to the commit leaves a file that no
      // document points at (docs/architecture.md, risk 7).
      await storage.upload(storagePath, file);
      kept = await transaction(commit);
    } finally {
      if (!kept) {
        try {
          await storage.remove(storagePath);
        } catch {
          // Harmless: nothing points at the file. The caller's result matters more.
          logger.warn({ documentId, versionId }, "could not remove an unused upload");
        }
      }
    }
  }

  return {
    async upload({ userId, db, filename, file }) {
      const version = await describeVersion(userId, randomUUID(), file);
      const title = titleFromFilename(filename);
      const identity = { userId, title, sha256: version.sha256 };

      // Early answers that save an upload. The transaction below decides for real.
      const duplicate = await documents.findDuplicate(db, identity);
      if (duplicate) return { documentId: duplicate, created: false };
      assertRoomFor(await documents.countDocuments(db, userId));

      let result = { documentId: version.documentId, created: true };
      await storeThenCommit(version, file, async (tx) => {
        const { count, duplicateId } = await documents.lockUploads(tx, identity);
        if (duplicateId) {
          result = { documentId: duplicateId, created: false };
          return false;
        }
        assertRoomFor(count);
        await documents.insertDocument(tx, { ...version, title });
        await enqueueIngestion(tx, { versionId: version.versionId, userId });
        return true;
      });
      return result;
    },

    async replace({ userId, documentId, file }) {
      const version = await describeVersion(userId, documentId, file);
      const owner = { userId, documentId };

      await storeThenCommit(version, file, async (tx) => {
        const status = await documents.lockDocument(tx, owner);
        if (!status) throw AppError.notFound("Document not found");
        // Otherwise the older of two pending versions could finish last and win.
        if (status === "processing" || status === "updating") throw stillProcessing();

        // Numbered before the failed ones go, so the new version never reuses their number.
        await documents.insertVersion(tx, version);
        const unused = await documents.deleteFailedVersions(tx, owner);
        if (unused.length > 0) await deps.enqueueFileRemoval(tx, unused);
        await documents.markPending(tx, owner);
        await enqueueIngestion(tx, { versionId: version.versionId, userId });
        return true;
      });
    },

    async retry(owner) {
      await transaction(async (tx) => {
        const status = await documents.lockDocument(tx, owner);
        if (!status) throw AppError.notFound("Document not found");
        if (status !== "failed" && status !== "update_failed") throw nothingToRetry();

        const versionId = await documents.requeueFailedVersion(tx, owner);
        if (!versionId) throw nothingToRetry();
        await documents.markPending(tx, owner);
        await enqueueIngestion(tx, { versionId, userId: owner.userId });
      });
    },

    async remove(owner) {
      await transaction(async (tx) => {
        const status = await documents.lockDocument(tx, owner);
        if (!status) throw AppError.notFound("Document not found");
        await deps.enqueueFileRemoval(tx, await documents.deleteDocument(tx, owner));
      });
    },

    async fileUrl({ userId, documentId, versionId, db, page }) {
      const file = await documents.findActiveFile(db, { userId, documentId, versionId });
      if (file.kind === "no-document") throw AppError.notFound("Document not found");
      if (file.kind === "not-active") throw AppError.sourceReplaced();
      return `${await storage.signedUrl(file.path, FILE_URL_SECONDS)}#page=${page}`;
    },
  };
}

/** The production wiring. */
export function documentDeps({
  env,
  pool,
  boss,
  logger,
}: {
  env: Env;
  pool: Pool;
  boss: PgBoss;
  logger: Logger;
}): DocumentDeps {
  return {
    limits: env,
    documents: documentRepository,
    storage: createFileStorage(env),
    logger,
    transaction: (fn) => withTransaction(pool, fn),
    // The group caps how many of one user's jobs run at the same time.
    enqueueIngestion: (tx, { versionId, userId }) =>
      enqueue(boss, tx, QUEUES.ingestVersion, { versionId }, { group: { id: userId } }),
    enqueueFileRemoval: (tx, paths) => enqueue(boss, tx, QUEUES.deleteStorageObjects, { paths }),
  };
}
