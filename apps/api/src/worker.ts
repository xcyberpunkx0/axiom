import { EnvError, loadEnv, type Env } from "./config/env";
import { createPool } from "./infrastructure/db";
import { createOpenAI, isKeyAccepted } from "./infrastructure/openai";
import { createBoss, createQueues, INGEST_CONCURRENCY, QUEUES } from "./infrastructure/queue";
import { createFileStorage } from "./repositories/file-storage";
import { createIngestion, ingestionDeps } from "./services/ingestion-service";
import { createStorageCleanup } from "./services/storage-cleanup";
import { createLogger } from "./shared/logger";

let env: Env;
try {
  env = loadEnv(process.env);
} catch (err) {
  // The logger needs LOG_LEVEL from env, so report straight to stderr.
  process.stderr.write(`${err instanceof EnvError ? err.message : "Failed to load environment"}\n`);
  process.exit(1);
}

const logger = createLogger(env.LOG_LEVEL);
const pool = createPool(env.DATABASE_URL, env.DB_POOL_MAX ?? 4, logger);
const boss = createBoss(pool, logger, "worker");

async function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, "shutting down");
  // boss.stop() gives running jobs 30 s; don't hang forever after that.
  setTimeout(() => process.exit(1), 40_000).unref();
  await boss.stop();
  await pool.end();
  process.exit(0);
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

async function start() {
  // Before any job is taken: a bad key must fail the deploy, not the documents.
  if (!(await isKeyAccepted(createOpenAI(env.OPENAI_API_KEY), logger))) {
    logger.fatal("OpenAI rejected OPENAI_API_KEY, so the worker cannot run");
    // Not process.exit(): on Windows, Node crashes if it exits right after a request.
    process.exitCode = 1;
    return;
  }

  await boss.start();
  await createQueues(boss);
  const ingestion = createIngestion(ingestionDeps({ env, pool, boss, logger }));
  await boss.work(
    QUEUES.ingestVersion,
    { localConcurrency: INGEST_CONCURRENCY, groupConcurrency: INGEST_CONCURRENCY },
    async ([job]) => ingestion.ingest(job?.data),
  );
  await boss.work(QUEUES.ingestVersionFailed, { includeMetadata: true }, async ([job]) =>
    ingestion.giveUp(job?.data, job?.sourceOutput),
  );
  const cleanUp = createStorageCleanup({ storage: createFileStorage(env), logger });
  await boss.work(QUEUES.deleteStorageObjects, async ([job]) => cleanUp(job?.data));
  logger.info("worker ready");
}

try {
  await start();
} catch (err) {
  logger.fatal({ err }, "worker failed to start");
  process.exit(1);
}
