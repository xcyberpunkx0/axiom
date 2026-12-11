import type { PgBoss } from "pg-boss";
import { z } from "zod";
import type { Env } from "../config/env";
import { withTransaction, type Pool, type Transaction } from "../infrastructure/db";
import { createDocumentParser, type DocumentParser } from "../infrastructure/document-parser";
import {
  createEmbedder,
  createOpenAI,
  createTranscriber,
  type EmbeddingProvider,
} from "../infrastructure/openai";
import { inspectPdf } from "../infrastructure/pdf";
import { enqueue, QUEUES } from "../infrastructure/queue";
import { createFileStorage, type FileStorage } from "../repositories/file-storage";
import * as ingestionRepository from "../repositories/ingestion-repository";
import { VersionGoneError } from "../repositories/ingestion-repository";
import {
  IngestionError,
  RETRYABLE_CODES,
  RetryableError,
  type RetryableErrorCode,
} from "../shared/errors";
import type { Logger } from "../shared/logger";
import { chunkDocument } from "./chunker";

export interface IngestionDeps {
  limits: Pick<Env, "MAX_DOCUMENT_PAGES">;
  versions: Pick<
    typeof ingestionRepository,
    "startStage" | "saveChunks" | "activateVersion" | "markFailed"
  >;
  storage: Pick<FileStorage, "download">;
  parser: DocumentParser;
  embedder: EmbeddingProvider;
  transaction: <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>;
  enqueueFileRemoval: (tx: Transaction, path: string) => Promise<unknown>;
  logger: Logger;
}

const JobData = z.object({ versionId: z.uuid() });
/** What pg-boss stored when a job failed. Anything else is a crash or a time limit. */
const FailedOutput = z.object({ code: z.enum(RETRYABLE_CODES) });

/** The handlers of the two ingestion queues. Throwing makes pg-boss try the job again. */
export function createIngestion(deps: IngestionDeps) {
  const { limits, versions, storage, parser, embedder, transaction, logger } = deps;

  async function checkPdf(file: Buffer): Promise<void> {
    const pdf = await inspectPdf(file);
    if (pdf.kind === "encrypted") throw new IngestionError("ENCRYPTED_PDF");
    if (pdf.kind !== "ok") throw new IngestionError("UNREADABLE_PDF");
    if (pdf.pageCount > limits.MAX_DOCUMENT_PAGES) throw new IngestionError("TOO_MANY_PAGES");
  }

  async function startStage(versionId: string, stage: "parsing" | "embedding") {
    const version = await transaction((tx) => versions.startStage(tx, versionId, stage));
    logger.info({ versionId, documentId: version.documentId, stage }, "ingestion stage");
    return version;
  }

  async function run(versionId: string): Promise<void> {
    const { documentId, storagePath, title } = await startStage(versionId, "parsing");
    const file = await storage.download(storagePath);
    await checkPdf(file);
    const { pages, ...stats } = await parser.parse(file);
    const chunks = chunkDocument(title, pages);
    if (chunks.length === 0) throw new IngestionError("NO_CONTENT");

    // activate_document_version() requires this status.
    await startStage(versionId, "embedding");
    const embeddings = await embedder.embed(chunks.map((chunk) => chunk.embeddingText));
    const embedded = chunks.map((chunk, i) => {
      const embedding = embeddings[i];
      if (!embedding) throw new Error("a chunk has no embedding");
      return { ...chunk, embedding };
    });

    // Two transactions: saving locks the version, activating the document and then the version.
    await transaction((tx) => versions.saveChunks(tx, versionId, embedded, stats));
    await transaction(async (tx) => {
      const oldPath = await versions.activateVersion(tx, versionId);
      if (oldPath) await deps.enqueueFileRemoval(tx, oldPath);
    });
    logger.info({ versionId, documentId, ...stats, chunks: chunks.length }, "version ready");
  }

  async function fail(versionId: string, code: string): Promise<void> {
    const marked = await transaction((tx) => versions.markFailed(tx, versionId, code));
    logger.warn({ versionId, code, marked }, "ingestion failed");
  }

  /** pg-boss stores what a handler throws, so that is never more than a code. */
  async function withSafeErrors(versionId: string, task: () => Promise<void>): Promise<void> {
    try {
      await task();
    } catch (err) {
      const code: RetryableErrorCode = err instanceof RetryableError ? err.code : "INTERNAL";
      logger.error({ versionId, code, ...describe(err) }, "ingestion attempt failed");
      throw new RetryableError(code);
    }
  }

  return {
    async ingest(data: unknown): Promise<void> {
      const { versionId } = JobData.parse(data);
      await withSafeErrors(versionId, async () => {
        try {
          await run(versionId);
        } catch (err) {
          if (err instanceof VersionGoneError) {
            logger.info({ versionId }, "nothing to ingest: version deleted or already finished");
          } else if (err instanceof IngestionError) {
            await fail(versionId, err.code);
          } else {
            throw err;
          }
        }
      });
    },

    /** For jobs whose retries ran out. `output` is what the last attempt threw. */
    async giveUp(data: unknown, output: unknown): Promise<void> {
      const { versionId } = JobData.parse(data);
      const failure = FailedOutput.safeParse(output);
      await withSafeErrors(versionId, () =>
        fail(versionId, failure.success ? failure.data.code : "INTERNAL"),
      );
    },
  };
}

/** An unknown error without its message, which may quote the document. */
function describe(err: unknown) {
  if (!(err instanceof Error)) return { errorName: typeof err };
  return {
    errorName: err.name,
    errorCode: "code" in err ? err.code : undefined,
    detail: err instanceof RetryableError ? err.message : undefined,
    frames: err.stack?.split("\n").filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)),
  };
}

/** The production wiring. */
export function ingestionDeps({
  env,
  pool,
  boss,
  logger,
}: {
  env: Env;
  pool: Pool;
  boss: PgBoss;
  logger: Logger;
}): IngestionDeps {
  const openai = createOpenAI(env.OPENAI_API_KEY);
  return {
    limits: env,
    versions: ingestionRepository,
    storage: createFileStorage(env),
    parser: createDocumentParser(createTranscriber(openai, env.VISION_MODEL, logger)),
    embedder: createEmbedder(openai, env.EMBEDDING_MODEL, logger),
    logger,
    transaction: (fn) => withTransaction(pool, fn),
    enqueueFileRemoval: (tx, path) =>
      enqueue(boss, tx, QUEUES.deleteStorageObjects, { paths: [path] }),
  };
}
