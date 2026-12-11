import { EnvError, loadEnv, type Env } from "./config/env";
import { createPool } from "./infrastructure/db";
import { createBoss, createQueues } from "./infrastructure/queue";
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

try {
  await boss.start();
  await createQueues(boss);
  // Queue handlers are registered here (Phase 3, step 5).
  logger.info("worker ready");
} catch (err) {
  logger.fatal({ err }, "worker failed to start");
  process.exit(1);
}
