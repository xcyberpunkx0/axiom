import { z } from "zod";
import { DocumentStatus, ExtractionMethod } from "./documents";

export const MAX_QUESTION_CHARS = 2000;
export const MAX_HISTORY_TURNS = 3;
export const MAX_HISTORY_CHARS = 4000;

// History is used only to rewrite a follow-up into a standalone question for
// retrieval. Previous answers are never evidence.
export const HistoryTurn = z.object({
  question: z.string().min(1),
  answer: z.string(),
});
export type HistoryTurn = z.infer<typeof HistoryTurn>;

export const ChatRequest = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
  documentIds: z.array(z.uuid()).min(1).max(100).optional(),
  history: z
    .array(HistoryTurn)
    .max(MAX_HISTORY_TURNS)
    .refine(
      (turns) =>
        turns.reduce((sum, t) => sum + t.question.length + t.answer.length, 0) <= MAX_HISTORY_CHARS,
      { message: `History must not exceed ${MAX_HISTORY_CHARS} characters` },
    )
    .default([]),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

export const AnswerStatus = z.enum(["answered", "insufficient_evidence"]);
export type AnswerStatus = z.infer<typeof AnswerStatus>;

// Provider-safe schema for OpenAI strict Structured Outputs: every field
// required, closed objects, no length/pattern keywords, no refinements.
// Business rules live in GroundedAnswer and are applied after generation.
export const GroundedAnswerOutput = z.strictObject({
  status: AnswerStatus,
  claims: z.array(
    z.strictObject({
      text: z.string(),
      evidence: z.array(
        z.strictObject({
          sourceId: z.string(),
          quote: z.string(),
        }),
      ),
    }),
  ),
});
export type GroundedAnswerOutput = z.infer<typeof GroundedAnswerOutput>;

// docs/architecture.md section 6, verbatim. Zod enforces min(1) evidence even
// if the provider ignores it.
export const GroundedAnswer = z
  .object({
    status: z.enum(["answered", "insufficient_evidence"]),
    claims: z
      .array(
        z.object({
          text: z.string().min(1).max(1000),
          evidence: z
            .array(
              z.object({
                sourceId: z.string().regex(/^S\d+$/),
                quote: z.string().min(1).max(400),
              }),
            )
            .min(1)
            .max(4),
        }),
      )
      .max(12),
  })
  .refine((a) => (a.status === "answered" ? a.claims.length > 0 : a.claims.length === 0));
export type GroundedAnswer = z.infer<typeof GroundedAnswer>;

export const Citation = z.object({
  n: z.int().positive(),
  documentId: z.uuid(),
  // Needed to grey out answers whose cited versions are no longer active.
  versionId: z.uuid(),
  documentTitle: z.string(),
  version: z.int().positive(),
  page: z.int().positive(),
  // The matched span of the stored chunk content, never the model's text.
  excerpt: z.string().min(1),
  extractionMethod: ExtractionMethod,
});
export type Citation = z.infer<typeof Citation>;

export const AbstainReason = z.enum([
  "no_relevant_sources",
  "documents_unavailable",
  "verification_failed",
  "sources_changed",
]);
export type AbstainReason = z.infer<typeof AbstainReason>;

const WorkspaceRevision = z.int().nonnegative();

/** A document that was not searched because it was not ready. */
export const UnavailableDocument = z.object({
  id: z.uuid(),
  title: z.string(),
  status: DocumentStatus.exclude(["ready"]),
});
export type UnavailableDocument = z.infer<typeof UnavailableDocument>;

export const ChatAnswer = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("answered"),
    claims: z
      .array(
        z.object({
          text: z.string().min(1),
          citations: z.array(z.int().positive()).min(1),
        }),
      )
      .min(1),
    citations: z.array(Citation).min(1),
    workspaceRevision: WorkspaceRevision,
    // Documents in scope that were not searched. The answer stands, but may be incomplete.
    unavailableDocuments: z.array(UnavailableDocument).optional(),
  }),
  // A normal 200 outcome, not an error.
  z.object({
    status: z.literal("insufficient_evidence"),
    reason: AbstainReason,
    message: z.string().min(1),
    workspaceRevision: WorkspaceRevision,
  }),
]);
export type ChatAnswer = z.infer<typeof ChatAnswer>;

export const ChatStatusEvent = z.object({
  stage: z.enum(["understanding", "searching", "generating", "verifying"]),
  message: z.string().min(1),
});
export type ChatStatusEvent = z.infer<typeof ChatStatusEvent>;
