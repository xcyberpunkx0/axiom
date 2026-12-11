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

export interface UploadInput {
  /** From the verified JWT. */
  userId: string;
  /** The caller's own client, so the duplicate check runs under RLS. */
  db: SupabaseClient;
  filename: string;
  file: Buffer;
}

/** `created: false` means the user already has this document, or it is being processed. */
export type UploadDocument = (
  input: UploadInput,
) => Promise<{ documentId: string; created: boolean }>;

export interface UploadDeps {
  limits: Pick<Env, "MAX_DOCUMENT_PAGES" | "MAX_DOCUMENTS_PER_USER">;
  documents: Pick<
    typeof documentRepository,
    "findDuplicate" | "countDocuments" | "lockUploads" | "insertDocument"
  >;
  storage: Pick<FileStorage, "upload" | "remove">;
  transaction: <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>;
  enqueueIngestion: (
    tx: Transaction,
    job: { versionId: string; userId: string },
  ) => Promise<unknown>;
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

export function createUploadDocument(deps: UploadDeps): UploadDocument {
  const { limits, documents, storage, transaction, enqueueIngestion, logger } = deps;

  function assertRoomFor(count: number) {
    if (count >= limits.MAX_DOCUMENTS_PER_USER) {
      throw AppError.limitExceeded(
        `You have reached the limit of ${limits.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload another.`,
      );
    }
  }

  return async ({ userId, db, filename, file }) => {
    const { pageCount } = await checkPdf(file, limits.MAX_DOCUMENT_PAGES);
    const title = titleFromFilename(filename);
    const sha256 = createHash("sha256").update(file).digest("hex");
    const identity = { userId, title, sha256 };

    // Early answers that save an upload. The transaction below decides for real.
    const duplicate = await documents.findDuplicate(db, identity);
    if (duplicate) return { documentId: duplicate, created: false };
    assertRoomFor(await documents.countDocuments(db, userId));

    const documentId = randomUUID();
    const versionId = randomUUID();
    const storagePath = `${userId}/${documentId}/${versionId}.pdf`;

    async function discardFile() {
      try {
        await storage.remove(storagePath);
      } catch {
        // Harmless: nothing points at the file. The caller's result matters more.
        logger.warn({ documentId, versionId }, "could not remove an unused upload");
      }
    }

    try {
      // Before the transaction, so a slow upload never holds a database
      // connection. A crash from here to the commit leaves a file that no
      // document points at (docs/architecture.md, risk 7).
      await storage.upload(storagePath, file);
      const result = await transaction(async (tx) => {
        const { count, duplicateId } = await documents.lockUploads(tx, identity);
        if (duplicateId) return { documentId: duplicateId, created: false };
        assertRoomFor(count);
        await documents.insertDocument(tx, {
          documentId,
          versionId,
          ...identity,
          storagePath,
          sizeBytes: file.length,
          pageCount,
        });
        await enqueueIngestion(tx, { versionId, userId });
        return { documentId, created: true };
      });
      if (!result.created) await discardFile();
      return result;
    } catch (err) {
      await discardFile();
      throw err;
    }
  };
}

/** The production wiring. */
export function uploadDeps({
  env,
  pool,
  boss,
  logger,
}: {
  env: Env;
  pool: Pool;
  boss: PgBoss;
  logger: Logger;
}): UploadDeps {
  return {
    limits: env,
    documents: documentRepository,
    storage: createFileStorage(env),
    logger,
    transaction: (fn) => withTransaction(pool, fn),
    // The group caps how many of one user's jobs run at the same time.
    enqueueIngestion: (tx, { versionId, userId }) =>
      enqueue(boss, tx, QUEUES.ingestVersion, { versionId }, { group: { id: userId } }),
  };
}
