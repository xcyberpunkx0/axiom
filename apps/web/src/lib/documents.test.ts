import type { Citation, DocumentDto, DocumentStatus, VersionDto } from "@axiom/contracts";
import { describe, expect, it } from "vitest";
import {
  failureMessage,
  fileProblem,
  isBusy,
  isOutdated,
  pagesNote,
  statusChanges,
} from "./documents";

const version = (overrides: Partial<VersionDto> = {}): VersionDto => ({
  id: "11111111-1111-4111-8111-111111111111",
  versionNumber: 1,
  status: "ready",
  pageCount: 100,
  indexedPageCount: 100,
  visionPageCount: 0,
  skippedPageCount: 0,
  warnings: null,
  errorCode: null,
  summary: null,
  suggestedQuestions: null,
  createdAt: "2026-12-01T00:00:00Z",
  ...overrides,
});

const document = (overrides: Partial<DocumentDto> = {}): DocumentDto => ({
  id: "22222222-2222-4222-8222-222222222222",
  title: "Handbook.pdf",
  status: "ready",
  activeVersion: version(),
  pendingVersion: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  ...overrides,
});

describe("isBusy", () => {
  it.each<[DocumentStatus, boolean]>([
    ["processing", true],
    ["updating", true],
    ["ready", false],
    ["failed", false],
    ["update_failed", false],
  ])("%s is %s", (status, busy) => {
    expect(isBusy(document({ status }))).toBe(busy);
  });
});

describe("pagesNote", () => {
  it("says how many pages were indexed when some were skipped", () => {
    expect(pagesNote(version({ indexedPageCount: 60, skippedPageCount: 40 }))).toBe(
      "60 of 100 pages indexed",
    );
  });

  it("says nothing about blank pages, which are not skipped", () => {
    expect(pagesNote(version({ indexedPageCount: 99 }))).toBeNull();
  });

  it("says nothing before the version is parsed", () => {
    const unparsed = { pageCount: null, indexedPageCount: null, skippedPageCount: null };
    expect(pagesNote(version(unparsed))).toBeNull();
  });
});

describe("failureMessage", () => {
  const codes = [
    "UNREADABLE_PDF",
    "ENCRYPTED_PDF",
    "TOO_MANY_PAGES",
    "NO_CONTENT",
    "VISION_TRUNCATED",
    "VISION_REFUSED",
    "AI_REQUEST_REJECTED",
    "AI_UNAVAILABLE",
    "STORAGE_UNAVAILABLE",
  ];

  it.each(codes)("explains %s", (code) => {
    expect(failureMessage(code)).not.toBe(failureMessage(null));
  });

  it("falls back for a code it does not know", () => {
    // "constructor" is on every object, so a careless lookup would return a function.
    for (const code of ["INTERNAL", "SOMETHING_NEW", "constructor"]) {
      expect(failureMessage(code)).toBe(failureMessage(null));
    }
  });
});

describe("fileProblem", () => {
  it("accepts a PDF of up to 20 MB, whatever the case of its extension", () => {
    expect(fileProblem({ name: "Handbook.PDF", size: 20 * 1024 * 1024 })).toBeNull();
  });

  it("rejects other files and files over 20 MB", () => {
    expect(fileProblem({ name: "notes.docx", size: 10 })).toContain("PDF");
    expect(fileProblem({ name: "big.pdf", size: 20 * 1024 * 1024 + 1 })).toContain("20 MB");
  });
});

describe("statusChanges", () => {
  it("names what was added, what changed and what went", () => {
    const other = document({ id: "33333333-3333-4333-8333-333333333333", title: "Policy.pdf" });
    expect(statusChanges([], [document({ status: "processing" })])).toBe(
      "Handbook.pdf: Processing.",
    );
    expect(statusChanges([document({ status: "processing" }), other], [document(), other])).toBe(
      "Handbook.pdf: Ready.",
    );
    expect(statusChanges([document(), other], [other])).toBe("Handbook.pdf: Deleted.");
  });

  it("is silent when nothing changed", () => {
    expect(statusChanges([document()], [document()])).toBe("");
  });
});

describe("isOutdated", () => {
  const citation = (overrides: Partial<Citation> = {}): Citation => ({
    n: 1,
    documentId: document().id,
    versionId: version().id,
    documentTitle: "Handbook.pdf",
    version: 1,
    page: 4,
    excerpt: "24 days of leave",
    extractionMethod: "native",
    ...overrides,
  });
  const replaced = version({ id: "33333333-3333-4333-8333-333333333333", versionNumber: 2 });

  it("is current while the cited version is active and ready", () => {
    expect(isOutdated([citation()], [document()])).toBe(false);
  });

  it.each<[string, DocumentDto[]]>([
    ["the version was replaced", [document({ activeVersion: replaced })]],
    ["a new version is processing", [document({ status: "updating" })]],
    ["a new version failed", [document({ status: "update_failed" })]],
    ["the document was deleted", []],
  ])("is outdated when %s", (_, documents) => {
    expect(isOutdated([citation()], documents)).toBe(true);
  });

  it("is outdated when one of several sources is", () => {
    const other = document({ id: "44444444-4444-4444-8444-444444444444", activeVersion: replaced });
    const both = [citation(), citation({ n: 2, documentId: other.id })];
    expect(isOutdated(both, [document(), other])).toBe(true);
  });

  it("is current until the documents have loaded", () => {
    expect(isOutdated([citation()], undefined)).toBe(false);
  });
});
