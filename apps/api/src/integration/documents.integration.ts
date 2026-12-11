// Runs against the real Supabase project in apps/api/.env: `pnpm test:integration`.
// Uploads real PDFs as throwaway users, then removes the users (rows cascade),
// their files and their queue jobs. Only the AI is fake. Jobs are run here one by
// one, by the handlers the worker uses, so no worker may be running meanwhile.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  ChatAnswer,
  DocumentDto,
  DocumentFileResponse,
  DocumentListResponse,
  type GroundedAnswerOutput,
} from "@axiom/contracts";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import { createPool } from "../infrastructure/db";
import { createDocumentParser } from "../infrastructure/document-parser";
import type { GenerationProvider } from "../infrastructure/openai";
import { createBoss, createQueues, QUEUES } from "../infrastructure/queue";
import { createUserClient, NO_SESSION } from "../infrastructure/supabase";
import { createFileStorage } from "../repositories/file-storage";
import { createServiceClient } from "../repositories/service-client";
import { chatDeps, createChat } from "../services/chat-service";
import { createDocumentService, documentDeps } from "../services/document-service";
import { createIngestion, ingestionDeps } from "../services/ingestion-service";
import { createStorageCleanup } from "../services/storage-cleanup";
import { createCaptureLogger, createPdf, parseSse } from "../testing";

process.loadEnvFile(new URL("../../.env", import.meta.url));
const env = loadEnv(process.env);
const admin = createServiceClient(env);
const bucket = admin.storage.from("documents");
const capture = createCaptureLogger();
const pool = createPool(env.DATABASE_URL, 3, capture.logger);
const boss = createBoss(pool, capture.logger, "worker");
const deps = documentDeps({ env, pool, boss, logger: capture.logger });

// Everything shares this vector, so status and ownership, not meaning, decide what is found.
const EMBEDDING = [1, ...Array<number>(1535).fill(0)];
const embedder = { embed: async (texts: string[]) => texts.map(() => EMBEDDING) };
/** Quotes the leave policy from the first source that has it, as the model would. */
const generate: GenerationProvider["generate"] = async ({ input, schema }) => {
  const found = [...input.matchAll(/<source id="(S\d+)"[^>]*>\n([^]*?)\n<\/source>/g)]
    .map(([, sourceId, text]) => ({ sourceId, quote: /Annual leave is \d+ days/.exec(text ?? "") }))
    .find(({ quote }) => quote);
  const reply: GroundedAnswerOutput =
    found?.sourceId && found.quote
      ? {
          status: "answered",
          claims: [
            {
              text: found.quote[0],
              evidence: [{ sourceId: found.sourceId, quote: found.quote[0] }],
            },
          ],
        }
      : { status: "insufficient_evidence", claims: [] };
  return schema.parse(reply);
};

const app = createApp({
  env,
  logger: capture.logger,
  documents: createDocumentService(deps),
  answerQuestion: createChat({
    ...chatDeps(env, capture.logger),
    embedder,
    generator: { generate },
  }),
});
const ingestion = createIngestion({
  ...ingestionDeps({ env, pool, boss, logger: capture.logger }),
  embedder,
  parser: createDocumentParser(() => Promise.reject(new Error("unexpected vision call"))),
});
const cleanUp = createStorageCleanup({ storage: createFileStorage(env), logger: capture.logger });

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
const post = (user: TestUser, file: Buffer, filename: string, path = "") =>
  request(app)
    .post(`/api/v1/documents${path}`)
    .set("Authorization", `Bearer ${user.token}`)
    .attach("file", file, filename);
const retry = (user: TestUser, documentId: string) =>
  request(app)
    .post(`/api/v1/documents/${documentId}/retry`)
    .set("Authorization", `Bearer ${user.token}`);
const remove = (user: TestUser, documentId: string) =>
  request(app)
    .delete(`/api/v1/documents/${documentId}`)
    .set("Authorization", `Bearer ${user.token}`);

/** The final answer. */
async function ask(user: TestUser): Promise<ChatAnswer> {
  const res = await request(app)
    .post("/api/v1/chat")
    .set("Authorization", `Bearer ${user.token}`)
    .send({ question: "How many days of annual leave are there?" });
  expect(res.status).toBe(200);
  const last = parseSse(res.text).at(-1);
  expect(last?.event).toBe("answer");
  return ChatAnswer.parse(last?.data);
}

/** Two pages with enough text to need no vision; the second holds the leave policy. */
async function createPolicy(days: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const filler = "Offices open at nine in the morning and close at six in the evening.";
  for (const line of ["This handbook applies to all staff.", `Annual leave is ${days} days.`]) {
    const text = [line, ...Array<string>(6).fill(filler)].join("\n");
    doc.addPage().drawText(text, { x: 50, y: 700, size: 11, lineHeight: 16 });
  }
  return Buffer.from(await doc.save());
}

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

/** Runs the job queued for the document's pending version, as the worker would. */
async function ingestPending(user: TestUser, documentId: string): Promise<DocumentDto> {
  const data = { versionId: (await getDocument(user, documentId)).pendingVersion?.id };
  expect((await jobs(user.id)).map((job) => job.data)).toContainEqual(data);
  await ingestion.ingest(data);
  return getDocument(user, documentId);
}

async function getDocument(user: TestUser, documentId: string): Promise<DocumentDto> {
  const res = await get(user, `/${documentId}`);
  expect(res.status).toBe(200);
  return DocumentDto.parse(res.body);
}

/** An ingested document. */
async function uploadPolicy(user: TestUser, days: number): Promise<DocumentDto> {
  const res = await post(user, await createPolicy(days), "Handbook.pdf");
  expect(res.status).toBe(202);
  return ingestPending(user, DocumentDto.parse(res.body).id);
}

async function removalJobs(userId: string) {
  const { rows } = await pool.query<{ data: { paths: string[] } }>(
    "select data from pgboss.job where name = $1 and data->'paths'->>0 like $2 || '/%'",
    [QUEUES.deleteStorageObjects, userId],
  );
  return rows.map((row) => row.data);
}

/** Runs the user's clean-up jobs, as the worker would. Running one twice is safe. */
async function removeQueuedFiles(userId: string): Promise<void> {
  for (const data of await removalJobs(userId)) await cleanUp(data);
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
    await pool.query(
      "delete from pgboss.job where name = $1 and data->'paths'->>0 like $2 || '/%'",
      [QUEUES.deleteStorageObjects, id],
    );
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

describe("replace and delete (real Supabase)", () => {
  let a: TestUser;
  let v1: DocumentDto;
  let v2: DocumentDto;
  let newFile: Buffer;

  beforeAll(async () => {
    a = await createTestUser();
    v1 = await uploadPolicy(a, 15);
    newFile = await createPolicy(22);
  });

  it("answers from version 1", async () => {
    expect(v1).toMatchObject({ status: "ready", activeVersion: { versionNumber: 1 } });
    expect(await ask(a)).toMatchObject({
      status: "answered",
      claims: [{ text: "Annual leave is 15 days" }],
      citations: [{ documentId: v1.id, versionId: v1.activeVersion?.id, version: 1, page: 2 }],
    });
  });

  it("leaves the document out of answers while version 2 is processed", async () => {
    const res = await post(a, newFile, "renamed.pdf", `/${v1.id}/versions`);
    expect(res.status).toBe(202);
    expect(DocumentDto.parse(res.body)).toMatchObject({
      id: v1.id,
      title: "Handbook",
      status: "updating",
      activeVersion: { id: v1.activeVersion?.id },
      pendingVersion: { versionNumber: 2, status: "queued" },
    });

    const answer = await ask(a);
    expect(answer).toMatchObject({
      status: "insufficient_evidence",
      reason: "documents_unavailable",
    });
    expect(JSON.stringify(answer)).not.toContain("15 days");
  });

  it("refuses another replacement meanwhile, and keeps nothing of it", async () => {
    const before = await storedFiles(a.id);
    const res = await post(a, await createPolicy(30), "Handbook.pdf", `/${v1.id}/versions`);
    expect(res.status).toBe(409);
    expect(await storedFiles(a.id)).toEqual(before);
  });

  it("answers from version 2 once it is ready", async () => {
    v2 = await ingestPending(a, v1.id);
    expect(v2).toMatchObject({
      status: "ready",
      activeVersion: { versionNumber: 2 },
      pendingVersion: null,
    });
    expect(await ask(a)).toMatchObject({
      status: "answered",
      claims: [{ text: "Annual leave is 22 days" }],
      citations: [{ documentId: v1.id, versionId: v2.activeVersion?.id, version: 2, page: 2 }],
    });
  });

  it("removes the file of version 1 and links to the one of version 2", async () => {
    await removeQueuedFiles(a.id);
    expect(await storedFiles(a.id)).toEqual([`${a.id}/${v1.id}/${v2.activeVersion?.id}.pdf`]);

    const open = (versionId = "") => get(a, `/${v1.id}/file?page=2&versionId=${versionId}`);
    // A citation of version 1 must never open version 2.
    const replaced = await open(v1.activeVersion?.id);
    expect(replaced.status).toBe(410);
    expect(replaced.body.error.code).toBe("SOURCE_REPLACED");

    const res = await open(v2.activeVersion?.id);
    expect(res.status).toBe(200);
    const { url } = DocumentFileResponse.parse(res.body);
    expect(new URL(url).hash).toBe("#page=2");
    const file = await fetch(url);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await file.arrayBuffer()).equals(newFile)).toBe(true);
  });

  it("deletes the document, then its file, and abstains from then on", async () => {
    expect((await remove(a, v1.id)).status).toBe(204);

    // Gone at once, although the file waits for the worker.
    expect((await get(a, `/${v1.id}`)).status).toBe(404);
    expect((await get(a, "")).body).toEqual({ documents: [] });
    const cited = `versionId=${v2.activeVersion?.id}`;
    expect((await get(a, `/${v1.id}/file?${cited}`)).status).toBe(404);
    expect(await ask(a)).toMatchObject({
      status: "insufficient_evidence",
      reason: "no_relevant_sources",
    });
    expect(await storedFiles(a.id)).toHaveLength(1);

    await removeQueuedFiles(a.id);
    expect(await storedFiles(a.id)).toEqual([]);
    expect((await remove(a, v1.id)).status).toBe(404);
  });

  it("logged no passage, link or token", () => {
    for (const secret of ["Annual leave", "Handbook", "renamed.pdf", "/object/sign/", a.token])
      expect(capture.text()).not.toContain(secret);
  });
});

describe("a replacement that fails (real Supabase)", () => {
  it("can be retried, or replaced again", async () => {
    const user = await createTestUser();
    const { id } = await uploadPolicy(user, 15);
    expect((await post(user, await createPolicy(22), "x.pdf", `/${id}/versions`)).status).toBe(202);
    const versionId = (await getDocument(user, id)).pendingVersion?.id;

    expect((await retry(user, id)).status).toBe(409);
    await ingestion.giveUp({ versionId }, { code: "AI_UNAVAILABLE" });
    expect(await getDocument(user, id)).toMatchObject({
      status: "update_failed",
      pendingVersion: { id: versionId, status: "failed", errorCode: "AI_UNAVAILABLE" },
    });
    // Version 1 may be out of date, so it is not used either.
    expect(await ask(user)).toMatchObject({ reason: "documents_unavailable" });

    const retried = await retry(user, id);
    expect(retried.status).toBe(202);
    expect(retried.body).toMatchObject({
      status: "updating",
      pendingVersion: { id: versionId, status: "queued", errorCode: null },
    });
    expect((await jobs(user.id)).filter((job) => job.data.versionId === versionId)).toHaveLength(2);

    await ingestion.giveUp({ versionId }, { code: "AI_UNAVAILABLE" });
    expect((await post(user, await createPolicy(30), "x.pdf", `/${id}/versions`)).status).toBe(202);
    const done = await ingestPending(user, id);
    expect(done).toMatchObject({ status: "ready", activeVersion: { versionNumber: 3 } });
    expect(await ask(user)).toMatchObject({ claims: [{ text: "Annual leave is 30 days" }] });

    await removeQueuedFiles(user.id);
    expect(await storedFiles(user.id)).toEqual([`${user.id}/${id}/${done.activeVersion?.id}.pdf`]);
  });

  it("does not come back when the document was deleted meanwhile", async () => {
    const user = await createTestUser();
    const res = await post(user, await createPolicy(15), "Handbook.pdf");
    const { id, pendingVersion } = DocumentDto.parse(res.body);
    expect((await remove(user, id)).status).toBe(204);

    await ingestion.ingest({ versionId: pendingVersion?.id });
    expect((await get(user, "")).body).toEqual({ documents: [] });
  });
});

describe("another user's document (real Supabase)", () => {
  it("gets the same 404 as a missing one on every route, and is not touched", async () => {
    const owner = await createTestUser();
    const other = await createTestUser();
    const document = await uploadPolicy(owner, 15);
    const file = await createPolicy(22);
    const before = {
      files: await storedFiles(owner.id),
      jobs: await jobs(owner.id),
      removals: await removalJobs(owner.id),
    };

    const routes: ((id: string) => request.Test)[] = [
      (id) => post(other, file, "Handbook.pdf", `/${id}/versions`),
      (id) => retry(other, id),
      (id) => remove(other, id),
      (id) => get(other, `/${id}/file?versionId=${document.activeVersion?.id}`),
    ];
    for (const route of routes) {
      const replies = [await route(document.id), await route(randomUUID())];
      expect(replies.map((reply) => reply.status)).toEqual([404, 404]);
      expect(replies[0]?.body.error.code).toBe("NOT_FOUND");
      expect(replies[0]?.body.error.message).toBe(replies[1]?.body.error.message);
    }

    expect(await getDocument(owner, document.id)).toEqual(document);
    expect({
      files: await storedFiles(owner.id),
      jobs: await jobs(owner.id),
      removals: await removalJobs(owner.id),
    }).toEqual(before);
    expect(await storedFiles(other.id)).toEqual([]);
    expect(await jobs(other.id)).toEqual([]);
  });
});
