import { createApp } from "./app";
import { EnvError, loadEnv, type Env } from "./config/env";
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
const server = createApp({ env, logger }).listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "api listening");
});

function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, "shutting down");
  server.close((err) => process.exit(err ? 1 : 0));
  // Keep-alive connections can hold close() open; don't hang forever.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
