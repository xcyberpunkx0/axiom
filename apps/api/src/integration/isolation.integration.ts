// Runs against the real Supabase project in apps/api/.env: `pnpm test:integration`.
// Creates two throwaway users, proves user B cannot read or change user A's
// data, then deletes both users (their rows cascade).
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import { createUserClient, NO_SESSION } from "../infrastructure/supabase";
import { createServiceClient } from "../repositories/service-client";
import { createCaptureLogger, noChat, noDocuments } from "../testing";

process.loadEnvFile(new URL("../../.env", import.meta.url));
const env = loadEnv(process.env);
const admin = createServiceClient(env);

const PERMISSION_DENIED = "42501";
const CANARY = "The isolation canary phrase is zanzibar.";
// Any non-zero vector works: cosine similarity with itself is 1.
const EMBEDDING = [1, ...Array<number>(1535).fill(0)];

interface TestUser {
  id: string;
  token: string;
  db: SupabaseClient;
}

const createdUserIds: string[] = [];
const IdRow = z.object({ id: z.uuid() });

/** Unwraps a supabase-js result, reporting only the error code (messages can echo data). */
function must<T>(result: { data: T | null; error: { code?: string } | null }, what: string): T {
  if (result.error || result.data === null) {
    throw new Error(`${what} failed (${result.error?.code ?? "no data"})`);
  }
  return result.data;
}

async function createTestUser(): Promise<TestUser> {
  const email = `axiom-test-${randomUUID()}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error)
    throw new Error(`createUser failed (${created.error.code ?? created.error.status})`);
  createdUserIds.push(created.data.user.id);

  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { auth: NO_SESSION });
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error)
    throw new Error(`signIn failed (${signedIn.error.code ?? signedIn.error.status})`);
  const token = signedIn.data.session.access_token;
  return { id: created.data.user.id, token, db: createUserClient(env, token) };
}

describe("cross-user isolation (real Supabase)", () => {
  let a: TestUser;
  let b: TestUser;
  let documentId: string;
  let versionId: string;
  let chunkId: string;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();

    documentId = IdRow.parse(
      must(
        await admin
          .from("documents")
          .insert({ user_id: a.id, title: "Isolation test" })
          .select("id")
          .single(),
        "insert document",
      ),
    ).id;
    versionId = IdRow.parse(
      must(
        await admin
          .from("document_versions")
          .insert({
            document_id: documentId,
            user_id: a.id,
            version_number: 1,
            storage_path: `${a.id}/${randomUUID()}.pdf`,
            file_sha256: randomBytes(32).toString("hex"),
            file_size_bytes: 1024,
            page_count: 1,
            status: "embedding",
          })
          .select("id")
          .single(),
        "insert version",
      ),
    ).id;
    chunkId = IdRow.parse(
      must(
        await admin
          .from("document_chunks")
          .insert({
            version_id: versionId,
            document_id: documentId,
            user_id: a.id,
            chunk_index: 0,
            page_start: 1,
            page_end: 1,
            content: CANARY,
            embedding_text: `Isolation test > Page 1\n${CANARY}`,
            extraction_method: "native",
            token_count: 8,
            embedding: EMBEDDING,
          })
          .select("id")
          .single(),
        "insert chunk",
      ),
    ).id;
    const activated = await admin.rpc("activate_document_version", { p_version_id: versionId });
    if (activated.error) throw new Error(`activate failed (${activated.error.code})`);
  });

  afterAll(async () => {
    // Runs even if seeding failed partway: every created user is recorded first.
    const failed: string[] = [];
    for (const id of createdUserIds) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) failed.push(id);
    }
    if (failed.length > 0) throw new Error(`Delete these test users by hand: ${failed.join(", ")}`);
  });

  it.each([
    ["documents", () => documentId],
    ["document_versions", () => versionId],
    ["document_chunks", () => chunkId],
  ])("%s: owner sees the row, the other user gets nothing", async (table, id) => {
    const own = await a.db.from(table).select("id").eq("id", id());
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ id: id() }]);

    const other = await b.db.from(table).select("id").eq("id", id());
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);
  });

  it("workspace_state: only the owner sees their revision row", async () => {
    const own = await a.db.from("workspace_state").select("user_id");
    expect(own.data).toEqual([{ user_id: a.id }]);
    const other = await b.db.from("workspace_state").select("user_id").eq("user_id", a.id);
    expect(other.data).toEqual([]);
  });

  it("hybrid_search returns the chunk to its owner only", async () => {
    const args = { query_text: "zanzibar canary", query_embedding: EMBEDDING, match_count: 5 };
    const own = await a.db.rpc("hybrid_search", args);
    expect(own.error).toBeNull();
    expect(z.array(z.object({ chunk_id: z.uuid() })).parse(own.data)).toEqual([
      expect.objectContaining({ chunk_id: chunkId }),
    ]);

    const other = await b.db.rpc("hybrid_search", args);
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);
  });

  it("versions_still_active is true for the owner and false for the other user", async () => {
    const args = { version_ids: [versionId] };
    expect((await a.db.rpc("versions_still_active", args)).data).toBe(true);
    expect((await b.db.rpc("versions_still_active", args)).data).toBe(false);
  });

  it("neither user can call activate_document_version", async () => {
    for (const user of [a, b]) {
      const { error } = await user.db.rpc("activate_document_version", { p_version_id: versionId });
      expect(error?.code).toBe(PERMISSION_DENIED);
    }
  });

  it("the other user cannot insert, update or delete", async () => {
    const insert = await b.db.from("documents").insert({ user_id: b.id, title: "Sneaky" });
    expect(insert.error?.code).toBe(PERMISSION_DENIED);

    const update = await b.db.from("documents").update({ title: "Hijacked" }).eq("id", documentId);
    expect(update.error?.code).toBe(PERMISSION_DENIED);

    const remove = await b.db.from("documents").delete().eq("id", documentId);
    expect(remove.error?.code).toBe(PERMISSION_DENIED);

    const after = must(
      await admin.from("documents").select("title").eq("id", documentId).single(),
      "read back document",
    );
    expect(after).toEqual({ title: "Isolation test" });
  });

  describe("GET /api/v1/workspace/revision with the real verifier", () => {
    const capture = createCaptureLogger();
    const app = createApp({
      env,
      logger: capture.logger,
      documents: noDocuments,
      answerQuestion: noChat,
    });
    const revision = () => request(app).get("/api/v1/workspace/revision");

    it("returns the owner's revision and 0 for a user with no documents", async () => {
      const own = await revision().set("Authorization", `Bearer ${a.token}`);
      expect(own.status).toBe(200);
      expect(own.body.revision).toBeGreaterThanOrEqual(1);

      const other = await revision().set("Authorization", `Bearer ${b.token}`);
      expect(other.status).toBe(200);
      expect(other.body).toEqual({ revision: 0 });

      expect(capture.text()).not.toContain(a.token);
    });

    it("rejects a forged token and a missing header with 401", async () => {
      const forged = await revision().set("Authorization", "Bearer not.a.real.jwt");
      expect(forged.status).toBe(401);
      expect(forged.body.error.code).toBe("UNAUTHENTICATED");

      const missing = await revision();
      expect(missing.status).toBe(401);
    });
  });
});
