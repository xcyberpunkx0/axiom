import { PgBoss, type SendOptions } from "pg-boss";
import type { Logger } from "../shared/logger";
import type { Pool, Transaction } from "./db";

export const QUEUES = {
  ingestVersion: "ingest-version",
  ingestVersionFailed: "ingest-version-failed",
  deleteStorageObjects: "delete-storage-objects",
} as const;

/** Documents processed at the same time, by one worker and for one user. */
export const INGEST_CONCURRENCY = 2;

const RETRY = { retryLimit: 3, retryDelay: 30, retryBackoff: true, retryDelayMax: 600 };

// Order matters: a dead-letter queue must exist before the queue that points at it.
export const QUEUE_OPTIONS = {
  // Receives jobs whose retries ran out, including when the worker crashed mid-job.
  [QUEUES.ingestVersionFailed]: RETRY,
  [QUEUES.ingestVersion]: {
    ...RETRY,
    deadLetter: QUEUES.ingestVersionFailed,
    // The heartbeat catches a dead worker within a minute. The time limit only has to
    // outlast the slowest honest run: two documents with the most vision pages allowed,
    // sharing the vision limiter, with every call timing out until its last retry.
    heartbeatSeconds: 60,
    expireInSeconds: 4 * 60 * 60,
  },
  [QUEUES.deleteStorageObjects]: RETRY,
};

/**
 * `worker` runs jobs and owns the pgboss schema and its maintenance. `sender`
 * only adds jobs, so it runs no background maintenance or migrations.
 */
export function createBoss(pool: Pool, logger: Logger, role: "worker" | "sender"): PgBoss {
  const boss = new PgBoss({
    db: { executeSql: (text, values) => pool.query(text, values) },
    schedule: false,
    supervise: role === "worker",
    migrate: role === "worker",
  });
  // Without a listener, a background polling error would crash the process.
  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
  return boss;
}

/** Safe to run on every boot. The update applies changed options to existing queues. */
export async function createQueues(boss: PgBoss): Promise<void> {
  for (const [name, options] of Object.entries(QUEUE_OPTIONS)) {
    await boss.createQueue(name, options);
    await boss.updateQueue(name, options);
  }
}

/** Adds a job inside the caller's transaction: both commit, or neither does. */
export async function enqueue(
  boss: PgBoss,
  tx: Transaction,
  queue: string,
  data: object,
  options: Omit<SendOptions, "db"> = {},
): Promise<string> {
  const id = await boss.send(queue, data, {
    ...options,
    db: { executeSql: (text, values) => tx.query(text, values) },
  });
  if (id === null) throw new Error(`pg-boss did not create a job on ${queue}`);
  return id;
}
