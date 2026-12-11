// Runs against the real database in apps/api/.env: `pnpm test:integration`.
// Proves a job and a row change commit or roll back together. Uses a throwaway
// user and queue, so a running worker never picks the jobs up.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../config/env";
import { createPool, withTransaction, type Pool, type Transaction } from "../infrastructure/db";
import { createBoss, createQueues, enqueue, QUEUES } from "../infrastructure/queue";
import { createServiceClient } from "../repositories/service-client";
import { createLogger } from "../shared/logger";

process.loadEnvFile(new URL("../../.env", import.meta.url));
const env = loadEnv(process.env);
const admin = createServiceClient(env);
const logger = createLogger("error");
const pool = createPool(env.DATABASE_URL, 3, logger);
const boss = createBoss(pool, logger, "worker");
const queue = `test-${randomUUID()}`;
let userId: string | undefined;

async function count(db: Pool | Transaction, marker: string) {
  const { rows } = await db.query(
    `select (select count(*)::int from public.documents where title = $1) as documents,
            (select count(*)::int from pgboss.job where name = $2 and data->>'marker' = $1) as jobs`,
    [marker, queue],
  );
  return rows[0];
}

async function insertAndEnqueue(tx: Transaction, marker: string) {
  await tx.query("insert into public.documents (user_id, title) values ($1, $2)", [userId, marker]);
  await enqueue(boss, tx, queue, { marker });
}

beforeAll(async () => {
  await boss.start();
  await createQueues(boss);
  await boss.createQueue(queue);
  const created = await admin.auth.admin.createUser({
    email: `axiom-test-${randomUUID()}@example.com`,
    email_confirm: true,
  });
  if (created.error) throw new Error(`createUser failed (${created.error.code})`);
  userId = created.data.user.id;
});

afterAll(async () => {
  await boss.deleteQueue(queue);
  await boss.stop();
  await pool.end();
  if (userId) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw new Error(`Delete this test user by hand: ${userId}`);
  }
});

describe("transactional enqueue (real database)", () => {
  it("commit: the row and the job both persist", async () => {
    const marker = randomUUID();
    await withTransaction(pool, async (tx) => {
      await insertAndEnqueue(tx, marker);
      // Not visible to other connections yet, so no worker can start early.
      expect(await count(pool, marker)).toEqual({ documents: 0, jobs: 0 });
    });
    expect(await count(pool, marker)).toEqual({ documents: 1, jobs: 1 });
  });

  it("rollback: neither persists", async () => {
    const marker = randomUUID();
    const failure = new Error("forced rollback");
    await expect(
      withTransaction(pool, async (tx) => {
        await insertAndEnqueue(tx, marker);
        // Both really were written before the rollback.
        expect(await count(tx, marker)).toEqual({ documents: 1, jobs: 1 });
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await count(pool, marker)).toEqual({ documents: 0, jobs: 0 });
  });
});

describe("queue settings (real database)", () => {
  it("ingest-version retries with backoff, heartbeats and dead-letters", async () => {
    await createQueues(boss); // a second boot must not fail
    expect(await boss.getQueue(QUEUES.ingestVersion)).toMatchObject({
      retryLimit: 3,
      retryBackoff: true,
      heartbeatSeconds: 60,
      expireInSeconds: 14_400,
      deadLetter: QUEUES.ingestVersionFailed,
    });
    expect(await boss.getQueue(QUEUES.deleteStorageObjects)).not.toBeNull();
  });

  it("the pgboss schema is closed to browser roles", async () => {
    const { rows } = await pool.query(
      `select r as role, has_schema_privilege(r, 'pgboss', 'usage') as usage
       from unnest(array['anon', 'authenticated']) r`,
    );
    expect(rows).toEqual([
      { role: "anon", usage: false },
      { role: "authenticated", usage: false },
    ]);
  });
});
