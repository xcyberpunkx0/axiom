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

export const VersionDto = z.object({
  id: z.uuid(),
  versionNumber: z.int().positive(),
  status: VersionStatus,
  pageCount: z.int().positive().nullable(),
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
