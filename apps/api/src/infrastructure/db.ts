import pg from "pg";
import type { Logger } from "../shared/logger";
import { SUPABASE_ROOT_CAS } from "./supabase-ca";

export type Pool = pg.Pool;
export type Transaction = pg.PoolClient;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** TLS is always on and fully verified, except for a database on this machine. */
export function poolConfig(databaseUrl: string): pg.PoolConfig {
  const url = new URL(databaseUrl);
  // pg lets URL parameters override the options below: `?sslmode=no-verify`
  // would turn verification off and `?host=` would change the server.
  url.search = "";
  return {
    connectionString: url.toString(),
    ssl: LOCAL_HOSTS.has(url.hostname) ? false : { ca: SUPABASE_ROOT_CAS },
    connectionTimeoutMillis: 10_000,
  };
}

/** `max` is a share of the session pooler's ~15 connections: see docs/development.md. */
export function createPool(databaseUrl: string, max: number, logger: Logger): Pool {
  const pool = new pg.Pool({ ...poolConfig(databaseUrl), max });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (err) => logger.error({ err }, "idle database connection failed"));
  return pool;
}

/** Commits when `fn` resolves and rolls back when it throws. */
export async function withTransaction<T>(
  pool: Pool,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  // The pool stops listening once a client is checked out; same crash as above.
  const onError = () => {
    broken = true;
  };
  client.on("error", onError);
  try {
    await client.query("begin");
    const result = await fn(client);
    // If `fn` swallowed a failed statement, Postgres answers COMMIT with a rollback.
    const { command } = await client.query("commit");
    if (command !== "COMMIT") throw new Error("Transaction was rolled back instead of committed");
    return result;
  } catch (err) {
    await client.query("rollback").catch(onError);
    throw err;
  } finally {
    client.removeListener("error", onError);
    client.release(broken);
  }
}
