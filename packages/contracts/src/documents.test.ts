import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DocumentStatus, ExtractionMethod, VersionStatus } from "./documents";

const migrationsDir = new URL("../../../supabase/migrations/", import.meta.url);

function sqlEnums(): Map<string, string[]> {
  const sql = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => readFileSync(new URL(f, migrationsDir), "utf8"))
    .join("\n");
  const enums = new Map<string, string[]>();
  for (const match of sql.matchAll(/create type public\.(\w+) as enum \(([^)]*)\)/gi)) {
    const [, name = "", body = ""] = match;
    enums.set(
      name,
      [...body.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? ""),
    );
  }
  return enums;
}

describe("contract enums mirror the migration", () => {
  const enums = sqlEnums();

  it.each([
    ["document_status", DocumentStatus.options],
    ["version_status", VersionStatus.options],
    ["extraction_method", ExtractionMethod.options],
  ])("%s", (name, options) => {
    expect(enums.get(name)).toEqual([...options]);
  });
});
