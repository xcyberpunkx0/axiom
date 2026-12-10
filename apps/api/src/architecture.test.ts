import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;
const IMPORTS_SERVICE_CLIENT =
  /(?:from|import\()\s*["'][^"']*\/repositories\/service-client(?:\.js)?["']/;

describe("architecture", () => {
  it("only repositories (and the seeding integration test) import the service-role client", () => {
    const offenders = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && join(SRC, file) !== import.meta.filename)
      .filter((file) => !/^repositories[\\/]/.test(file) && !file.endsWith(".integration.ts"))
      .filter((file) => IMPORTS_SERVICE_CLIENT.test(readFileSync(join(SRC, file), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("detects a violating import", () => {
    expect(IMPORTS_SERVICE_CLIENT.test('import { x } from "../repositories/service-client";')).toBe(
      true,
    );
  });
});
