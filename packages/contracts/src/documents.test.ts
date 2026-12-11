import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DocumentStatus, ExtractionMethod, VersionDto, VersionStatus } from "./documents";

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

describe("VersionDto page stats", () => {
  const version = {
    id: "a1000000-0000-4000-8000-000000000001",
    versionNumber: 1,
    status: "ready",
    pageCount: 62,
    indexedPageCount: 59,
    visionPageCount: 60,
    skippedPageCount: 3,
    warnings: ["VISION_PAGE_LIMIT_REACHED", "UNREADABLE_PAGES", "PARTIALLY_UNREADABLE"],
    errorCode: null,
    summary: null,
    suggestedQuestions: null,
    createdAt: "2026-12-11T12:00:00+00:00",
  };

  it("accepts a partly indexed version, and one that is not parsed yet", () => {
    expect(VersionDto.safeParse(version).success).toBe(true);
    const unparsed = {
      indexedPageCount: null,
      visionPageCount: null,
      skippedPageCount: null,
      warnings: null,
    };
    expect(VersionDto.safeParse({ ...version, ...unparsed }).success).toBe(true);
  });

  it.each([
    ["an unknown warning", { warnings: ["SOMETHING_ELSE"] }],
    ["a negative count", { skippedPageCount: -1 }],
  ])("rejects %s", (_name, change) => {
    expect(VersionDto.safeParse({ ...version, ...change }).success).toBe(false);
  });
});
