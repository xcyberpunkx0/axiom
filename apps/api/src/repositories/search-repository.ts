import { ExtractionMethod } from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Source } from "../services/citation-validator";

const MATCH_COUNT = 8;

const SearchRow = z.object({
  document_id: z.uuid(),
  version_id: z.uuid(),
  document_title: z.string(),
  version_number: z.number(),
  // A chunk never spans pages, so its first page is its only one.
  page_start: z.number(),
  content: z.string(),
  extraction_method: ExtractionMethod,
  // Null when only the other half of the search found the chunk.
  vector_similarity: z.number().nullable(),
  keyword_score: z.number().nullable(),
});

export interface SearchHit {
  source: Omit<Source, "id">;
  similarity: number | null;
  keywordScore: number | null;
}

// Both take the user-scoped client: the SQL functions run as the caller, so
// RLS and auth.uid() decide what is visible. Errors carry the code only:
// PostgREST messages can echo the question.

/** The best passages for the question, best first, from documents that are ready. */
export async function hybridSearch(
  db: SupabaseClient,
  args: { question: string; embedding: number[]; documentIds?: string[] | undefined },
): Promise<SearchHit[]> {
  const { data, error } = await db.rpc("hybrid_search", {
    query_text: args.question,
    query_embedding: args.embedding,
    match_count: MATCH_COUNT,
    filter_document_ids: args.documentIds ?? null,
  });
  if (error) throw new Error(`hybrid search failed (${error.code})`);
  return z
    .array(SearchRow)
    .parse(data)
    .map((row) => ({
      source: {
        documentId: row.document_id,
        versionId: row.version_id,
        documentTitle: row.document_title,
        version: row.version_number,
        page: row.page_start,
        content: row.content,
        extractionMethod: row.extraction_method,
      },
      similarity: row.vector_similarity,
      keywordScore: row.keyword_score,
    }));
}

/** False when any of these versions was replaced or deleted, or its document is not ready. */
export async function versionsStillActive(
  db: SupabaseClient,
  versionIds: string[],
): Promise<boolean> {
  const { data, error } = await db.rpc("versions_still_active", { version_ids: versionIds });
  if (error) throw new Error(`version check failed (${error.code})`);
  return z.boolean().parse(data);
}
