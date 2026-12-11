import { createApp } from "./app";
import { EnvError, loadEnv, type Env } from "./config/env";
import { createPool } from "./infrastructure/db";
import { createBoss } from "./infrastructure/queue";
import { chatDeps, createChat } from "./services/chat-service";
import { createUploadDocument, uploadDeps } from "./services/document-service";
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
const pool = createPool(env.DATABASE_URL, env.DB_POOL_MAX ?? 3, logger);
const boss = createBoss(pool, logger, "sender");
try {
  // On a fresh database the first attempts fail until the worker has installed the queue schema.
  await boss.start({ attempts: 5 });
} catch (err) {
  logger.fatal({ err }, "api failed to start");
  process.exit(1);
}

const uploadDocument = createUploadDocument(uploadDeps({ env, pool, boss, logger }));
const answerQuestion = createChat(chatDeps(env, logger));
const server = createApp({ env, logger, uploadDocument, answerQuestion }).listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "api listening");
});

function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, "shutting down");
  server.close(async (err) => {
    await boss.stop();
    await pool.end();
    process.exit(err ? 1 : 0);
  });
  // Keep-alive connections can hold close() open; don't hang forever.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
