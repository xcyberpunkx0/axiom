import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;
const IMPORTS_SERVICE_CLIENT =
  /(?:from|import\()\s*["'][^"']*\/repositories\/service-client(?:\.js)?["']/;
const IMPORTS_PG = /(?:from|import\()\s*["']pg["']/;

/** Files whose imports match, outside the allowed folders. */
function offenders(pattern: RegExp, allowed: RegExp): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && join(SRC, file) !== import.meta.filename)
    .filter((file) => !allowed.test(file))
    .filter((file) => pattern.test(readFileSync(join(SRC, file), "utf8")));
}

describe("architecture", () => {
  it("only repositories (and the seeding integration tests) import the service-role client", () => {
    expect(offenders(IMPORTS_SERVICE_CLIENT, /^repositories[\\/]|\.integration\.ts$/)).toEqual([]);
  });

  it("only infrastructure and repositories import pg", () => {
    expect(offenders(IMPORTS_PG, /^(?:infrastructure|repositories)[\\/]/)).toEqual([]);
  });

  it("detects a violating import", () => {
    expect(IMPORTS_SERVICE_CLIENT.test('import { x } from "../repositories/service-client";')).toBe(
      true,
    );
    expect(IMPORTS_PG.test('import pg from "pg";')).toBe(true);
    expect(IMPORTS_PG.test('import { PgBoss } from "pg-boss";')).toBe(false);
  });
});
