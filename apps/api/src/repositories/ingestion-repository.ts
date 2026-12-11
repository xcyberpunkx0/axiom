import pg from "pg";
import { z } from "zod";
import type { ParsedDocument } from "../infrastructure/document-parser";
import type { Transaction } from "../infrastructure/db";
import type { Chunk } from "../services/chunker";

// The worker has no JWT. The user id of everything it writes comes from the
// version row, which the API wrote with the verified one.

/** The version was deleted, is already finished, or another attempt has taken it over. */
export class VersionGoneError extends Error {
  override name = "VersionGoneError";
}

const INSERT_BATCH = 100;

const VersionRow = z.object({
  document_id: z.uuid(),
  storage_path: z.string(),
  title: z.string(),
});

/** Moves an unfinished version to this status. */
export async function startStage(
  tx: Transaction,
  versionId: string,
  status: "parsing" | "embedding",
): Promise<{ documentId: string; storagePath: string; title: string }> {
  const { rows } = await tx.query(
    `update public.document_versions v
        set status = $2, updated_at = now()
       from public.documents d
      where v.id = $1 and d.id = v.document_id and v.status in ('queued', 'parsing', 'embedding')
      returning v.document_id, v.storage_path, d.title`,
    [versionId, status],
  );
  if (rows.length === 0) throw new VersionGoneError();
  const row = VersionRow.parse(rows[0]);
  return { documentId: row.document_id, storagePath: row.storage_path, title: row.title };
}

export interface EmbeddedChunk extends Chunk {
  embedding: number[];
}

export type VersionStats = Omit<ParsedDocument, "pages">;

/** Replaces the version's chunks, so running it again changes nothing. */
export async function saveChunks(
  tx: Transaction,
  versionId: string,
  chunks: EmbeddedChunk[],
  stats: VersionStats,
): Promise<void> {
  // Holds off a deletion, and any other attempt at this version, until the commit.
  const { rowCount } = await tx.query(
    `update public.document_versions
        set indexed_page_count = $2, vision_page_count = $3, skipped_page_count = $4,
            warnings = $5, updated_at = now()
      where id = $1 and status = 'embedding'`,
    [
      versionId,
      stats.indexedPageCount,
      stats.visionPageCount,
      stats.skippedPageCount,
      stats.warnings,
    ],
  );
  if (rowCount === 0) throw new VersionGoneError();

  await tx.query("delete from public.document_chunks where version_id = $1", [versionId]);
  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    const rows = chunks.slice(i, i + INSERT_BATCH).map((chunk) => ({
      chunk_index: chunk.chunkIndex,
      page_start: chunk.pageStart,
      page_end: chunk.pageEnd,
      section_path: chunk.sectionPath,
      content: chunk.content,
      embedding_text: chunk.embeddingText,
      contains_table: chunk.containsTable,
      extraction_method: chunk.extractionMethod,
      token_count: chunk.tokenCount,
      embedding: JSON.stringify(chunk.embedding),
    }));
    await tx.query(
      `insert into public.document_chunks
         (version_id, document_id, user_id, chunk_index, page_start, page_end, section_path,
          content, embedding_text, contains_table, extraction_method, token_count, embedding)
       select v.id, v.document_id, v.user_id, r.chunk_index, r.page_start, r.page_end,
              r.section_path, r.content, r.embedding_text, r.contains_table,
              r.extraction_method, r.token_count, r.embedding::extensions.vector
         from public.document_versions v,
              jsonb_to_recordset($2::jsonb) as r(
                chunk_index int, page_start int, page_end int, section_path text[], content text,
                embedding_text text, contains_table boolean,
                extraction_method public.extraction_method, token_count int, embedding text)
        where v.id = $1`,
      [versionId, JSON.stringify(rows)],
    );
  }
}

// no_data_found: deleted. invalid_parameter_value: no longer 'embedding', so not ours any more.
const GONE = new Set(["P0002", "22023"]);

/** Makes the version the document's active one. Returns the file of the version it replaced. */
export async function activateVersion(tx: Transaction, versionId: string): Promise<string | null> {
  try {
    const { rows } = await tx.query("select public.activate_document_version($1) as old_path", [
      versionId,
    ]);
    return z.object({ old_path: z.string().nullable() }).parse(rows[0]).old_path;
  } catch (err) {
    if (err instanceof pg.DatabaseError && GONE.has(err.code ?? "")) throw new VersionGoneError();
    throw err;
  }
}

/** False when there was nothing to mark: the version is gone or already finished. */
export async function markFailed(
  tx: Transaction,
  versionId: string,
  errorCode: string,
): Promise<boolean> {
  // The document first, as in activation and deletion: another order could deadlock.
  await tx.query(
    `select 1
       from public.documents
      where id = (select document_id from public.document_versions where id = $1)
        for update`,
    [versionId],
  );
  const { rowCount } = await tx.query(
    `update public.document_versions
        set status = 'failed', error_code = $2, updated_at = now()
      where id = $1 and status in ('queued', 'parsing', 'embedding')`,
    [versionId, errorCode],
  );
  if (rowCount === 0) return false;
  await tx.query(
    `update public.documents d
        set updated_at = now(),
            status = case when exists (
                       select 1 from public.document_versions a
                        where a.document_id = d.id and a.is_active)
                     then 'update_failed' else 'failed' end::public.document_status
       from public.document_versions v
      where v.id = $1 and d.id = v.document_id`,
    [versionId],
  );
  return true;
}
