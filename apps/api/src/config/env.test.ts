import { describe, expect, it } from "vitest";
import { validEnvSource } from "../testing";
import { EnvError, loadEnv } from "./env";

function loadError(source: Record<string, string | undefined>): string {
  try {
    loadEnv(source);
  } catch (err) {
    expect(err).toBeInstanceOf(EnvError);
    return (err as EnvError).message;
  }
  throw new Error("expected loadEnv to throw");
}

describe("loadEnv", () => {
  it("parses a valid environment and applies defaults", () => {
    const env = loadEnv(validEnvSource);
    expect(env.PORT).toBe(4000);
    expect(env.RELEVANCE_FLOOR).toBe(0.3);
    expect(env.MAX_FILE_SIZE_MB).toBe(20);
    expect(env.MAX_DOCUMENT_PAGES).toBe(300);
    expect(env.MAX_DOCUMENTS_PER_USER).toBe(20);
    expect(env.DB_POOL_MAX).toBeUndefined();
  });

  it("names every missing variable", () => {
    const message = loadError({});
    for (const name of [
      "WEB_ORIGIN",
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "DATABASE_URL",
      "OPENAI_API_KEY",
      "EMBEDDING_MODEL",
      "GENERATION_MODEL",
      "VISION_MODEL",
      "RELEVANCE_FLOOR",
    ]) {
      expect(message).toContain(name);
    }
  });

  it("rejects the transaction pooler port 6543", () => {
    const message = loadError({
      ...validEnvSource,
      DATABASE_URL: "postgresql://postgres:pw@db.example.supabase.co:6543/postgres",
    });
    expect(message).toMatch(/DATABASE_URL: .*6543/);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    const message = loadError({ ...validEnvSource, DATABASE_URL: "mysql://u:p@host:5432/db" });
    expect(message).toContain("DATABASE_URL");
  });

  it("rejects a connection string in SUPABASE_SERVICE_ROLE_KEY without echoing it", () => {
    const value = "postgresql://postgres.ref:KEY-SECRET@pooler.example.com:5432/postgres";
    const message = loadError({ ...validEnvSource, SUPABASE_SERVICE_ROLE_KEY: value });
    expect(message).toMatch(/SUPABASE_SERVICE_ROLE_KEY: Looks like a URL/);
    expect(message).not.toContain("KEY-SECRET");
  });

  it("parses DB_POOL_MAX and rejects a pool with no connections", () => {
    expect(loadEnv({ ...validEnvSource, DB_POOL_MAX: "2" }).DB_POOL_MAX).toBe(2);
    expect(loadError({ ...validEnvSource, DB_POOL_MAX: "0" })).toContain("DB_POOL_MAX");
  });

  it("rejects an out-of-range RELEVANCE_FLOOR", () => {
    expect(loadError({ ...validEnvSource, RELEVANCE_FLOOR: "1.5" })).toContain("RELEVANCE_FLOOR");
  });

  it("never echoes values in the error", () => {
    const secrets = {
      DATABASE_URL: "postgresql://admin:Hunter2-db-secret@pooler.example.com:6543/postgres",
      WEB_ORIGIN: "not-a-url-ORIGIN-SECRET",
      SUPABASE_URL: "nope-SUPABASE-SECRET",
      RELEVANCE_FLOOR: "FLOOR-SECRET",
      PORT: "PORT-SECRET",
    };
    const message = loadError({ ...validEnvSource, ...secrets });
    for (const value of [...Object.values(secrets), "Hunter2", "SECRET"]) {
      expect(message).not.toContain(value);
    }
  });
});
