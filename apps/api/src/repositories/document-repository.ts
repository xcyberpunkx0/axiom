import {
  DocumentStatus,
  VersionStatus,
  VersionWarning,
  type DocumentDto,
  type VersionDto,
} from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Transaction } from "../infrastructure/db";

const VersionRow = z.object({
  id: z.uuid(),
  version_number: z.number(),
  status: VersionStatus,
  is_active: z.boolean(),
  page_count: z.number().nullable(),
  indexed_page_count: z.number().nullable(),
  vision_page_count: z.number().nullable(),
  skipped_page_count: z.number().nullable(),
  warnings: z.array(VersionWarning).nullable(),
  error_code: z.string().nullable(),
  summary: z.string().nullable(),
  suggested_questions: z.array(z.string()).nullable(),
  created_at: z.string(),
});
type VersionRow = z.infer<typeof VersionRow>;

const DocumentRow = z.object({
  id: z.uuid(),
  title: z.string(),
  status: DocumentStatus,
  created_at: z.string(),
  updated_at: z.string(),
  document_versions: z.array(VersionRow),
});
type DocumentRow = z.infer<typeof DocumentRow>;

const DOCUMENT_COLUMNS = `id, title, status, created_at, updated_at,
  document_versions (id, version_number, status, is_active, page_count, indexed_page_count,
    vision_page_count, skipped_page_count, warnings, error_code, summary, suggested_questions,
    created_at)`;

function toVersionDto(row: VersionRow): VersionDto {
  return {
    id: row.id,
    versionNumber: row.version_number,
    status: row.status,
    pageCount: row.page_count,
    indexedPageCount: row.indexed_page_count,
    visionPageCount: row.vision_page_count,
    skippedPageCount: row.skipped_page_count,
    warnings: row.warnings,
    errorCode: row.error_code,
    summary: row.summary,
    suggestedQuestions: row.suggested_questions,
    createdAt: row.created_at,
  };
}

function toDocumentDto(row: DocumentRow): DocumentDto {
  const newest = row.document_versions.toSorted((a, b) => b.version_number - a.version_number)[0];
  const active = row.document_versions.find((version) => version.is_active);
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    activeVersion: active ? toVersionDto(active) : null,
    pendingVersion: newest && !newest.is_active ? toVersionDto(newest) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Reads take the user-scoped client: RLS limits them to the caller's rows, and
// the explicit user_id filter keeps them correct even if a policy changes.
// Errors carry the code only: PostgREST messages can echo query details.

export async function listDocuments(db: SupabaseClient, userId: string): Promise<DocumentDto[]> {
  const { data, error } = await db
    .from("documents")
    .select(DOCUMENT_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`documents list failed (${error.code})`);
  return z.array(DocumentRow).parse(data).map(toDocumentDto);
}

/** Null when the document does not exist or belongs to someone else. */
export async function findDocument(
  db: SupabaseClient,
  userId: string,
  documentId: string,
): Promise<DocumentDto | null> {
  const { data, error } = await db
    .from("documents")
    .select(DOCUMENT_COLUMNS)
    .eq("user_id", userId)
    .eq("id", documentId)
    .maybeSingle();
  if (error) throw new Error(`documents read failed (${error.code})`);
  return data ? toDocumentDto(DocumentRow.parse(data)) : null;
}

const FileRow = z.object({
  document_versions: z.array(z.object({ storage_path: z.string() })).max(1),
});

export type ActiveFile =
  | { kind: "found"; path: string }
  // Also when the document belongs to someone else.
  | { kind: "no-document" }
  | { kind: "not-active" };

/** The file of exactly this version, if it is still the one that answers come from. */
export async function findActiveFile(
  db: SupabaseClient,
  { userId, documentId, versionId }: OwnedDocument & { versionId: string },
): Promise<ActiveFile> {
  const { data, error } = await db
    .from("documents")
    .select("document_versions (storage_path)")
    .eq("user_id", userId)
    .eq("id", documentId)
    // These filter the embedded versions: the document comes back even if none match.
    .eq("document_versions.id", versionId)
    .eq("document_versions.is_active", true)
    .eq("document_versions.status", "ready")
    .maybeSingle();
  if (error) throw new Error(`file read failed (${error.code})`);
  if (!data) return { kind: "no-document" };
  const version = FileRow.parse(data).document_versions[0];
  return version ? { kind: "found", path: version.storage_path } : { kind: "not-active" };
}

/** The same file under the same title, for the same user. */
export interface UploadIdentity {
  userId: string;
  title: string;
  sha256: string;
}

const DuplicateRows = z.array(z.object({ document_id: z.uuid() }));

/**
 * The id of the user's document that already is this upload, or will be once
 * it finishes processing. A failed version does not count: uploading again is
 * how the user recovers from it.
 */
export async function findDuplicate(
  db: SupabaseClient,
  { userId, title, sha256 }: UploadIdentity,
): Promise<string | null> {
  const { data, error } = await db
    .from("document_versions")
    .select("document_id, documents!inner(title)")
    .eq("user_id", userId)
    .eq("file_sha256", sha256)
    .neq("status", "failed")
    .eq("documents.title", title)
    .limit(1);
  if (error) throw new Error(`duplicate check failed (${error.code})`);
  return DuplicateRows.parse(data)[0]?.document_id ?? null;
}

export async function countDocuments(db: SupabaseClient, userId: string): Promise<number> {
  const { count, error } = await db
    .from("documents")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  if (error || count === null) throw new Error(`documents count failed (${error?.code})`);
  return count;
}

/**
 * The authoritative version of the two checks above. It first waits for any
 * other upload of this user to commit, and holds the lock until this
 * transaction ends, so parallel uploads cannot all see room for one more or
 * all miss each other as duplicates.
 */
export async function lockUploads(
  tx: Transaction,
  { userId, title, sha256 }: UploadIdentity,
): Promise<{ count: number; duplicateId: string | null }> {
  await tx.query("select pg_advisory_xact_lock(hashtextextended('upload:' || $1, 0))", [userId]);
  const counted = await tx.query(
    "select count(*)::int as count from public.documents where user_id = $1",
    [userId],
  );
  const duplicates = await tx.query(
    `select v.document_id
       from public.document_versions v
       join public.documents d on d.id = v.document_id
      where v.user_id = $1 and d.title = $2 and v.file_sha256 = $3 and v.status <> 'failed'
      limit 1`,
    [userId, title, sha256],
  );
  return {
    count: z.object({ count: z.number() }).parse(counted.rows[0]).count,
    duplicateId: DuplicateRows.parse(duplicates.rows)[0]?.document_id ?? null,
  };
}

/** A document, and the user it must belong to for anything to happen. */
export interface OwnedDocument {
  userId: string;
  documentId: string;
}

export interface NewVersion extends OwnedDocument {
  versionId: string;
  storagePath: string;
  sha256: string;
  sizeBytes: number;
  pageCount: number;
}

/** Inserts the document and its first version. */
export async function insertDocument(
  tx: Transaction,
  { title, ...version }: NewVersion & { title: string },
): Promise<void> {
  await tx.query("insert into public.documents (id, user_id, title) values ($1, $2, $3)", [
    version.documentId,
    version.userId,
    title,
  ]);
  await insertVersion(tx, version);
}

/** Adds the next version. For an existing document, the caller holds its lock. */
export async function insertVersion(tx: Transaction, version: NewVersion): Promise<void> {
  await tx.query(
    `insert into public.document_versions
       (id, document_id, user_id, version_number, storage_path, file_sha256, file_size_bytes, page_count)
     values ($1, $2, $3,
             (select coalesce(max(version_number), 0) + 1
                from public.document_versions
               where document_id = $2 and user_id = $3),
             $4, $5, $6, $7)`,
    [
      version.versionId,
      version.documentId,
      version.userId,
      version.storagePath,
      version.sha256,
      version.sizeBytes,
      version.pageCount,
    ],
  );
}

/** Holds the document until the transaction ends. Null when the user has no such document. */
export async function lockDocument(
  tx: Transaction,
  { userId, documentId }: OwnedDocument,
): Promise<DocumentStatus | null> {
  const { rows } = await tx.query(
    "select status from public.documents where id = $1 and user_id = $2 for update",
    [documentId, userId],
  );
  return rows.length > 0 ? z.object({ status: DocumentStatus }).parse(rows[0]).status : null;
}

function storagePaths(rows: unknown[]): string[] {
  return z
    .array(z.object({ storage_path: z.string() }))
    .parse(rows)
    .map((row) => row.storage_path);
}

/** Deletes the versions that never worked. Returns their files. */
export async function deleteFailedVersions(
  tx: Transaction,
  { userId, documentId }: OwnedDocument,
): Promise<string[]> {
  const { rows } = await tx.query(
    `delete from public.document_versions
      where document_id = $1 and user_id = $2 and status = 'failed'
      returning storage_path`,
    [documentId, userId],
  );
  return storagePaths(rows);
}

/** Deletes the document with all its versions and chunks. Returns its files. The caller holds its lock. */
export async function deleteDocument(
  tx: Transaction,
  { userId, documentId }: OwnedDocument,
): Promise<string[]> {
  const { rows } = await tx.query(
    "select storage_path from public.document_versions where document_id = $1 and user_id = $2",
    [documentId, userId],
  );
  await tx.query("delete from public.documents where id = $1 and user_id = $2", [
    documentId,
    userId,
  ]);
  return storagePaths(rows);
}

/** Puts the newest version back in line, if it failed. Returns its id, or null. */
export async function requeueFailedVersion(
  tx: Transaction,
  { userId, documentId }: OwnedDocument,
): Promise<string | null> {
  const { rows } = await tx.query(
    `update public.document_versions
        set status = 'queued', error_code = null, error_message = null, updated_at = now()
      where id = (select id
                    from public.document_versions
                   where document_id = $1 and user_id = $2
                   order by version_number desc
                   limit 1)
        and status = 'failed'
      returning id`,
    [documentId, userId],
  );
  return rows.length > 0 ? z.object({ id: z.uuid() }).parse(rows[0]).id : null;
}

/** Takes the document out of search until its newest version is ready. */
export async function markPending(
  tx: Transaction,
  { userId, documentId }: OwnedDocument,
): Promise<void> {
  await tx.query(
    `update public.documents d
        set status = (case when exists (select 1
                                          from public.document_versions v
                                         where v.document_id = d.id and v.is_active)
                           then 'updating' else 'processing' end)::public.document_status,
            updated_at = now()
      where d.id = $1 and d.user_id = $2`,
    [documentId, userId],
  );
}
