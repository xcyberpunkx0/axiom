// Runs against the real Supabase project in apps/api/.env: `pnpm test:integration`.
// Uploads real PDFs as throwaway users, then removes the users (rows cascade),
// their files and their queue jobs.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DocumentDto, DocumentListResponse } from "@axiom/contracts";
import { createClient } from "@supabase/supabase-js";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import { createPool } from "../infrastructure/db";
import { createBoss, createQueues, QUEUES } from "../infrastructure/queue";
import { createUserClient, NO_SESSION } from "../infrastructure/supabase";
import { createServiceClient } from "../repositories/service-client";
import { createDocumentService, documentDeps } from "../services/document-service";
import { createCaptureLogger, createPdf, noChat } from "../testing";

process.loadEnvFile(new URL("../../.env", import.meta.url));
const env = loadEnv(process.env);
const admin = createServiceClient(env);
const bucket = admin.storage.from("documents");
const capture = createCaptureLogger();
const pool = createPool(env.DATABASE_URL, 3, capture.logger);
const boss = createBoss(pool, capture.logger, "worker");
const deps = documentDeps({ env, pool, boss, logger: capture.logger });
const app = createApp({
  env,
  logger: capture.logger,
  documents: createDocumentService(deps),
  answerQuestion: noChat,
});

interface TestUser {
  id: string;
  token: string;
}
const createdUserIds: string[] = [];

async function createTestUser(): Promise<TestUser> {
  const email = `axiom-test-${randomUUID()}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw new Error(`createUser failed (${created.error.code})`);
  createdUserIds.push(created.data.user.id);
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { auth: NO_SESSION });
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw new Error(`signIn failed (${signedIn.error.code})`);
  return { id: created.data.user.id, token: signedIn.data.session.access_token };
}

const get = (user: TestUser, path: string) =>
  request(app).get(`/api/v1/documents${path}`).set("Authorization", `Bearer ${user.token}`);
const post = (user: TestUser, file: Buffer, filename: string) =>
  request(app)
    .post("/api/v1/documents")
    .set("Authorization", `Bearer ${user.token}`)
    .attach("file", file, filename);

async function jobs(userId: string) {
  const { rows } = await pool.query(
    "select data, state::text from pgboss.job where name = $1 and group_id = $2",
    [QUEUES.ingestVersion, userId],
  );
  return rows;
}

/** Every file the user has in storage, whatever document it belongs to. */
async function storedFiles(userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    "select name from storage.objects where bucket_id = 'documents' and name like $1 || '/%' order by name",
    [userId],
  );
  return rows.map((row) => row.name);
}

beforeAll(async () => {
  await boss.start();
  await createQueues(boss);
});

afterAll(async () => {
  const problems: string[] = [];
  for (const id of createdUserIds) {
    const files = await storedFiles(id);
    if (files.length > 0) {
      const { error } = await bucket.remove(files);
      if (error) problems.push(`files of ${id}`);
    }
    await pool.query("delete from pgboss.job where name = $1 and group_id = $2", [
      QUEUES.ingestVersion,
      id,
    ]);
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) problems.push(`user ${id}`);
  }
  await boss.stop();
  await pool.end();
  if (problems.length > 0) throw new Error(`Delete by hand: ${problems.join(", ")}`);
});

describe("upload, list and get (real Supabase)", () => {
  let a: TestUser;
  let b: TestUser;
  let file: Buffer;
  let uploaded: DocumentDto;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    file = await createPdf(2);
  });

  it("accepts an upload with 202", async () => {
    const res = await post(a, file, "Leave Policy.pdf");
    expect(res.status).toBe(202);
    uploaded = DocumentDto.parse(res.body);
    expect(uploaded).toMatchObject({
      title: "Leave Policy",
      status: "processing",
      activeVersion: null,
      pendingVersion: { versionNumber: 1, status: "queued", pageCount: 2, errorCode: null },
    });
  });

  it("stored the exact file under the user's own path", async () => {
    const path = `${a.id}/${uploaded.id}/${uploaded.pendingVersion?.id}.pdf`;
    expect(await storedFiles(a.id)).toEqual([path]);
    const { data, error } = await bucket.download(path);
    if (error) throw new Error(`download failed (${error.name})`);
    const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    expect(sha256(Buffer.from(await data.arrayBuffer()))).toBe(sha256(file));
  });

  it("queued exactly one job, holding only the version id", async () => {
    expect(await jobs(a.id)).toEqual([
      { data: { versionId: uploaded.pendingVersion?.id }, state: "created" },
    ]);
  });

  it("the owner can list and get it", async () => {
    const list = await get(a, "");
    expect(list.status).toBe(200);
    expect(DocumentListResponse.parse(list.body)).toEqual({ documents: [uploaded] });

    const one = await get(a, `/${uploaded.id}`);
    expect(one.status).toBe(200);
    expect(DocumentDto.parse(one.body)).toEqual(uploaded);
  });

  it("another user gets 404 and an empty list", async () => {
    const other = await get(b, `/${uploaded.id}`);
    expect(other.status).toBe(404);
    // Identical to a document that never existed.
    const missing = await get(b, `/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(other.body.error.message).toBe(missing.body.error.message);

    const list = await get(b, "");
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ documents: [] });
  });

  it("another user cannot read the file from storage", async () => {
    const path = `${a.id}/${uploaded.id}/${uploaded.pendingVersion?.id}.pdf`;
    const storage = createUserClient(env, b.token).storage.from("documents");
    expect((await storage.download(path)).data).toBeNull();
    expect((await storage.createSignedUrl(path, 60)).data).toBeNull();
  });

  it("rejects a disguised file and leaves nothing behind", async () => {
    const res = await post(b, Buffer.from("MZ not a pdf"), "invoice.pdf");
    expect(res.status).toBe(415);
    expect(await storedFiles(b.id)).toEqual([]);
    expect(await jobs(b.id)).toEqual([]);
    expect((await get(b, "")).body).toEqual({ documents: [] });
  });

  it("the same file and title returns the document while it is still processing", async () => {
    for (const status of ["queued", "parsing", "embedding"]) {
      const { error } = await admin
        .from("document_versions")
        .update({ status })
        .eq("id", uploaded.pendingVersion?.id);
      expect(error).toBeNull();
      const again = await post(a, file, "Leave Policy.pdf");
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ id: uploaded.id, pendingVersion: { status } });
    }
    // The early check already finds it, so the file is not even sent to storage.
    const noStorage = createDocumentService({
      ...deps,
      storage: { ...deps.storage, upload: () => Promise.reject(new Error("stored a duplicate")) },
    });
    const db = createUserClient(env, a.token);
    expect(
      await noStorage.upload({ userId: a.id, db, filename: "Leave Policy.pdf", file }),
    ).toEqual({
      documentId: uploaded.id,
      created: false,
    });
    expect(await storedFiles(a.id)).toHaveLength(1);
    expect(await jobs(a.id)).toHaveLength(1);
  });

  it("and once it is active", async () => {
    const versionId = uploaded.pendingVersion?.id;
    const embedding = await admin
      .from("document_versions")
      .update({ status: "embedding" })
      .eq("id", versionId);
    expect(embedding.error).toBeNull();
    const activated = await admin.rpc("activate_document_version", { p_version_id: versionId });
    expect(activated.error).toBeNull();

    const again = await post(a, file, "Leave Policy.pdf");
    expect(again.status).toBe(200);
    expect(DocumentDto.parse(again.body)).toMatchObject({
      id: uploaded.id,
      status: "ready",
      activeVersion: { id: versionId, status: "ready" },
      pendingVersion: null,
    });
    expect(await jobs(a.id)).toHaveLength(1);

    // A different title, or the same file from another user, is a new document.
    expect((await post(a, file, "Other.pdf")).status).toBe(202);
    expect((await post(b, file, "Leave Policy.pdf")).status).toBe(202);
  });

  it("parallel uploads cannot pass the document limit", async () => {
    const c = await createTestUser();
    const limited = createDocumentService({
      ...deps,
      limits: { ...deps.limits, MAX_DOCUMENTS_PER_USER: 2 },
    });
    const db = createUserClient(env, c.token);
    const files = await Promise.all([1, 2, 3, 4, 5].map((n) => createPdf(1, `File ${n}`)));
    const results = await Promise.allSettled(
      files.map((pdf, n) => limited.upload({ userId: c.id, db, filename: `${n}.pdf`, file: pdf })),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const result of results) {
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ code: "LIMIT_EXCEEDED" });
    }
    expect(await storedFiles(c.id)).toHaveLength(2);
    expect(await jobs(c.id)).toHaveLength(2);
    expect((await get(c, "")).body.documents).toHaveLength(2);
  });

  it("parallel uploads of one file create one document", async () => {
    const user = await createTestUser();
    const pdf = await createPdf(1, "Double click");
    const results = await Promise.all([1, 2, 3].map(() => post(user, pdf, "Twice.pdf")));

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 202]);
    expect(new Set(results.map((r) => DocumentDto.parse(r.body).id)).size).toBe(1);
    expect(await storedFiles(user.id)).toHaveLength(1);
    expect(await jobs(user.id)).toHaveLength(1);
  });

  it("a failed version does not block uploading the file again", async () => {
    const user = await createTestUser();
    const first = DocumentDto.parse((await post(user, file, "Retry.pdf")).body);
    const { error } = await admin
      .from("document_versions")
      .update({ status: "failed" })
      .eq("id", first.pendingVersion?.id);
    expect(error).toBeNull();
    expect((await post(user, file, "Retry.pdf")).status).toBe(202);
  });

  it("a failed transaction leaves no document, job or file", async () => {
    const d = await createTestUser();
    let storedBefore: string[] = [];
    const broken = createDocumentService({
      ...deps,
      enqueueIngestion: async () => {
        storedBefore = await storedFiles(d.id);
        throw new Error("queue down");
      },
    });
    const db = createUserClient(env, d.token);
    await expect(broken.upload({ userId: d.id, db, filename: "x.pdf", file })).rejects.toThrow(
      "queue down",
    );
    expect(storedBefore).toHaveLength(1);
    expect(await storedFiles(d.id)).toEqual([]);
    expect((await get(d, "")).body).toEqual({ documents: [] });
    expect(await jobs(d.id)).toEqual([]);
  });

  it("logged no titles, file names or tokens", () => {
    expect(capture.text()).toContain("request completed");
    for (const secret of ["Leave Policy", "invoice.pdf", a.token, b.token])
      expect(capture.text()).not.toContain(secret);
  });
});
