import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { poolConfig, withTransaction, type Pool } from "./db";
import { SUPABASE_ROOT_CAS } from "./supabase-ca";

describe("poolConfig", () => {
  const remote = "postgresql://user:p%40ss@aws-0.pooler.supabase.com:5432/postgres";

  it("verifies TLS against Supabase's root certificates for a remote host", () => {
    expect(poolConfig(remote).ssl).toEqual({ ca: SUPABASE_ROOT_CAS });
  });

  it("drops URL parameters that could disable verification or change the host", () => {
    const config = poolConfig(`${remote}?sslmode=no-verify&host=evil.example.com`);
    expect(config.connectionString).toBe(remote);
    expect(config.ssl).toEqual({ ca: SUPABASE_ROOT_CAS });
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])("skips TLS for %s", (host) => {
    expect(poolConfig(`postgresql://postgres:postgres@${host}:54322/postgres`).ssl).toBe(false);
  });

  it("does not treat a lookalike host as local", () => {
    expect(poolConfig("postgresql://u:p@localhost.example.com/db").ssl).not.toBe(false);
  });
});

describe("withTransaction", () => {
  function fakePool(respond: (sql: string) => { command: string } = () => ({ command: "COMMIT" })) {
    const statements: string[] = [];
    const release = vi.fn();
    const client = Object.assign(new EventEmitter(), {
      query: async (sql: string) => {
        statements.push(sql);
        return respond(sql);
      },
      release,
    });
    return {
      pool: { connect: async () => client } as unknown as Pool,
      client,
      statements,
      release,
    };
  }

  it("commits and returns the result", async () => {
    const { pool, statements, release } = fakePool();
    await expect(withTransaction(pool, async () => 42)).resolves.toBe(42);
    expect(statements).toEqual(["begin", "commit"]);
    expect(release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("rolls back and rethrows", async () => {
    const { pool, statements, release } = fakePool();
    const failure = new Error("boom");
    await expect(withTransaction(pool, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(statements).toEqual(["begin", "rollback"]);
    expect(release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("fails when Postgres turns the commit into a rollback", async () => {
    const { pool } = fakePool(() => ({ command: "ROLLBACK" }));
    await expect(withTransaction(pool, async () => 42)).rejects.toThrow(/rolled back/);
  });

  it("survives a dropped connection and discards it", async () => {
    const { pool, client, release } = fakePool();
    await withTransaction(pool, async () => {
      client.emit("error", new Error("connection lost"));
    });
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
    expect(client.listenerCount("error")).toBe(0);
  });
});
