// Runs against the real Supabase project in apps/api/.env: `pnpm test:integration`.
// Asks questions over HTTP as throwaway users with real tokens, then deletes the
// users (their rows cascade). Only the AI is fake, so the results repeat.
import { randomBytes, randomUUID } from "node:crypto";
import { ChatAnswer, ErrorEnvelope, type GroundedAnswerOutput } from "@axiom/contracts";
import { createClient } from "@supabase/supabase-js";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import type { GenerationProvider } from "../infrastructure/openai";
import { NO_SESSION } from "../infrastructure/supabase";
import { createServiceClient } from "../repositories/service-client";
import { chatDeps, createChat } from "../services/chat-service";
import { createCaptureLogger, noDocuments, parseSse } from "../testing";

process.loadEnvFile(new URL("../../.env", import.meta.url));
const env = loadEnv(process.env);
const admin = createServiceClient(env);
const capture = createCaptureLogger();

// The question and every chunk share this vector, so ownership, not meaning, decides what is found.
const EMBEDDING = [1, ...Array<number>(1535).fill(0)];
const QUOTE = "Annual leave is 15 days a year.";

/** What happens while the model "thinks". */
let whileGenerating: () => Promise<void> = async () => {};
/** Quotes whichever source holds QUOTE, as the model would; abstains when none does. */
const generate = vi.fn<GenerationProvider["generate"]>(async ({ input, schema }) => {
  await whileGenerating();
  const sourceId = [...input.matchAll(/<source id="(S\d+)"[^>]*>\n([^]*?)\n<\/source>/g)].find(
    ([, , content]) => content?.includes(QUOTE),
  )?.[1];
  const reply: GroundedAnswerOutput = sourceId
    ? { status: "answered", claims: [{ text: QUOTE, evidence: [{ sourceId, quote: QUOTE }] }] }
    : { status: "insufficient_evidence", claims: [] };
  return schema.parse(reply);
});

const app = createApp({
  env,
  logger: capture.logger,
  documents: noDocuments,
  answerQuestion: createChat({
    ...chatDeps(env, capture.logger),
    embedder: { embed: async () => [EMBEDDING] },
    generator: { generate: generate as GenerationProvider["generate"] },
  }),
});

interface TestUser {
  id: string;
  token: string;
}
interface Page {
  page: number;
  content: string;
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
  if (created.error) throw new Error(`createUser failed (${created.error.code})`);
  createdUserIds.push(created.data.user.id);
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { auth: NO_SESSION });
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw new Error(`signIn failed (${signedIn.error.code})`);
  return { id: created.data.user.id, token: signedIn.data.session.access_token };
}

/** Adds a version with one chunk per page, as ingestion would, and makes it the active one. */
async function addVersion(user: TestUser, documentId: string, number: number, pages: Page[]) {
  const version = await admin
    .from("document_versions")
    .insert({
      document_id: documentId,
      user_id: user.id,
      version_number: number,
      storage_path: `${user.id}/${randomUUID()}.pdf`,
      file_sha256: randomBytes(32).toString("hex"),
      file_size_bytes: 1024,
      page_count: pages.length,
      status: "embedding",
    })
    .select("id")
    .single();
  const versionId = IdRow.parse(must(version, "insert version")).id;
  const chunks = await admin
    .from("document_chunks")
    .insert(
      pages.map(({ page, content }, i) => ({
        version_id: versionId,
        document_id: documentId,
        user_id: user.id,
        chunk_index: i,
        page_start: page,
        page_end: page,
        content,
        embedding_text: content,
        extraction_method: "native",
        token_count: 8,
        embedding: EMBEDDING,
      })),
    )
    .select("id");
  must(chunks, "insert chunks");
  const activated = await admin.rpc("activate_document_version", { p_version_id: versionId });
  if (activated.error) throw new Error(`activate failed (${activated.error.code})`);
  return versionId;
}

async function addDocument(user: TestUser, title: string, pages: Page[]) {
  const document = await admin
    .from("documents")
    .insert({ user_id: user.id, title })
    .select("id")
    .single();
  const id = IdRow.parse(must(document, "insert document")).id;
  return { id, versionId: await addVersion(user, id, 1, pages) };
}

async function setStatus(documentId: string, status: "ready" | "updating") {
  const result = await admin.from("documents").update({ status }).eq("id", documentId).select("id");
  must(result, "update document");
}

const post = (user: TestUser, body: object) =>
  request(app).post("/api/v1/chat").set("Authorization", `Bearer ${user.token}`).send(body);

/** The final answer. */
async function ask(user: TestUser, documentIds?: string[]): Promise<ChatAnswer> {
  const res = await post(user, { question: "How much annual leave is there?", documentIds });
  expect(res.status).toBe(200);
  const last = parseSse(res.text).at(-1);
  expect(last?.event).toBe("answer");
  return ChatAnswer.parse(last?.data);
}

beforeEach(() => {
  whileGenerating = async () => {};
  generate.mockClear();
});

afterAll(async () => {
  const failed: string[] = [];
  for (const id of createdUserIds) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) failed.push(id);
  }
  if (failed.length > 0) throw new Error(`Delete these test users by hand: ${failed.join(", ")}`);
});

describe("asking about your own documents (real Supabase)", () => {
  let a: TestUser;
  let handbook: { id: string; versionId: string };
  let menu: { id: string; versionId: string };

  beforeAll(async () => {
    a = await createTestUser();
    handbook = await addDocument(a, "Handbook", [
      { page: 3, content: "Offices open at 9." },
      { page: 7, content: `Leave policy. ${QUOTE} Ask your manager.` },
    ]);
    menu = await addDocument(a, "Menu", [{ page: 1, content: "Soup is served on Mondays." }]);
  });

  it("answers with the document, version and page the quote is on", async () => {
    expect(await ask(a)).toMatchObject({
      status: "answered",
      claims: [{ text: QUOTE, citations: [1] }],
      citations: [
        {
          n: 1,
          documentId: handbook.id,
          versionId: handbook.versionId,
          documentTitle: "Handbook",
          version: 1,
          page: 7,
          excerpt: QUOTE.replace(/\.$/, ""),
        },
      ],
    });
  });

  it("searches only the documents that were chosen", async () => {
    expect(await ask(a, [handbook.id])).toMatchObject({ status: "answered" });
    expect(generate.mock.lastCall?.[0].input).not.toContain("Soup");

    expect(await ask(a, [menu.id])).toMatchObject({ reason: "no_relevant_sources" });
    expect(generate.mock.lastCall?.[0].input).not.toContain(QUOTE);
  });

  it("answers from the other documents while one updates, and says which it skipped", async () => {
    await setStatus(menu.id, "updating");
    try {
      expect(await ask(a)).toMatchObject({
        status: "answered",
        unavailableDocuments: [{ id: menu.id, title: "Menu", status: "updating" }],
      });
      expect(generate.mock.lastCall?.[0].input).not.toContain("Soup");
    } finally {
      await setStatus(menu.id, "ready");
    }
  });

  it("says a document is updating, rather than that the answer is not there", async () => {
    await setStatus(handbook.id, "updating");
    try {
      const answer = await ask(a);
      expect(answer).toMatchObject({ reason: "documents_unavailable" });
      expect(answer).toHaveProperty("message", expect.stringContaining('"Handbook" is still'));
      expect(generate.mock.lastCall?.[0].input).not.toContain(QUOTE);
    } finally {
      await setStatus(handbook.id, "ready");
    }
  });

  // Last: it leaves the handbook on version 2.
  it("discards an answer whose document was replaced meanwhile, then cites the new version", async () => {
    let newVersionId = "";
    whileGenerating = async () => {
      newVersionId = await addVersion(a, handbook.id, 2, [
        { page: 9, content: `New policy. ${QUOTE}` },
      ]);
    };
    const discarded = await ask(a);
    expect(discarded).toMatchObject({ reason: "sources_changed" });
    expect(discarded).not.toHaveProperty("citations");

    whileGenerating = async () => {};
    expect(await ask(a)).toMatchObject({
      status: "answered",
      citations: [{ versionId: newVersionId, version: 2, page: 9 }],
    });
  });
});

describe("other people's documents (real Supabase)", () => {
  let a: TestUser;
  let b: TestUser;
  let secret: { id: string; versionId: string };

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    secret = await addDocument(a, "Secret plan", [{ page: 1, content: `ZANZIBAR ${QUOTE}` }]);
  });

  it("finds nothing for a user with no documents, without calling the model", async () => {
    expect(await ask(b)).toMatchObject({ reason: "no_relevant_sources" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("gives the model only the asker's own passages", async () => {
    await addDocument(b, "Shopping list", [{ page: 1, content: "Buy milk." }]);
    const res = await post(b, { question: "How much annual leave is there?" });

    expect(parseSse(res.text).at(-1)?.data).toMatchObject({ reason: "no_relevant_sources" });
    const input = generate.mock.lastCall?.[0].input;
    expect(input).toContain("Buy milk.");
    for (const text of [input, res.text]) {
      expect(text).not.toContain("ZANZIBAR");
      expect(text).not.toContain("Secret plan");
    }
  });

  it("answers the owner's identical question", async () => {
    expect(await ask(a)).toMatchObject({ status: "answered" });
  });

  it("returns the same 404 for another user's document as for one that does not exist", async () => {
    const replies = await Promise.all(
      [secret.id, randomUUID()].map((id) => post(b, { question: "Q", documentIds: [id] })),
    );
    const errors = replies.map((res) => {
      expect(res.status).toBe(404);
      const { code, message } = ErrorEnvelope.parse(res.body).error;
      return { code, message };
    });
    expect(errors[0]).toEqual(errors[1]);
    expect(errors[0]?.code).toBe("NOT_FOUND");
    expect(generate).not.toHaveBeenCalled();
  });

  it("logs no passage, question or token", () => {
    const logged = capture.text();
    for (const secretText of ["ZANZIBAR", "Annual leave", "annual leave", a.token, b.token]) {
      expect(logged).not.toContain(secretText);
    }
  });
});
