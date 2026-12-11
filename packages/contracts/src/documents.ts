import { z } from "zod";

// These three enums mirror the Postgres enums in supabase/migrations.
// documents.test.ts fails if they drift apart.
export const DocumentStatus = z.enum([
  "processing",
  "ready",
  "updating",
  "failed",
  "update_failed",
]);
export type DocumentStatus = z.infer<typeof DocumentStatus>;

export const VersionStatus = z.enum(["queued", "parsing", "embedding", "ready", "failed"]);
export type VersionStatus = z.infer<typeof VersionStatus>;

export const ExtractionMethod = z.enum(["native", "vision"]);
export type ExtractionMethod = z.infer<typeof ExtractionMethod>;

/** Problems that left a version usable but incomplete. A failed version has an errorCode instead. */
export const VersionWarning = z.enum([
  "VISION_PAGE_LIMIT_REACHED",
  // Some pages were skipped.
  "UNREADABLE_PAGES",
  // Some pages were indexed from their text layer alone; tables or images on them are missing.
  "PARTIALLY_UNREADABLE",
]);
export type VersionWarning = z.infer<typeof VersionWarning>;

export const VersionDto = z.object({
  id: z.uuid(),
  versionNumber: z.int().positive(),
  status: VersionStatus,
  pageCount: z.int().positive().nullable(),
  // Null until the version has been parsed.
  indexedPageCount: z.int().nonnegative().nullable(),
  visionPageCount: z.int().nonnegative().nullable(),
  skippedPageCount: z.int().nonnegative().nullable(),
  warnings: z.array(VersionWarning).nullable(),
  errorCode: z.string().nullable(),
  // AI-generated and uncited: shown with a label, never used as evidence.
  summary: z.string().nullable(),
  suggestedQuestions: z.array(z.string()).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type VersionDto = z.infer<typeof VersionDto>;

export const DocumentDto = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(255),
  status: DocumentStatus,
  activeVersion: VersionDto.nullable(),
  // The version being ingested (first upload or replacement), if any.
  pendingVersion: VersionDto.nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type DocumentDto = z.infer<typeof DocumentDto>;

/** Newest first. */
export const DocumentListResponse = z.object({ documents: z.array(DocumentDto) });
export type DocumentListResponse = z.infer<typeof DocumentListResponse>;

/** A link to the original PDF, open at a page. It works for anyone who has it, for five minutes. */
export const DocumentFileResponse = z.object({ url: z.url() });
export type DocumentFileResponse = z.infer<typeof DocumentFileResponse>;
