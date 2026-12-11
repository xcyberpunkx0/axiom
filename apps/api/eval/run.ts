// `pnpm eval -- --floor 0.30`: the RAG evaluation against the dev Supabase project in
// apps/api/.env, with the real embedder, vision and answering models. Throwaway users
// upload the fixtures, ask questions/questions.json, then are removed with their files
// and jobs. Jobs run here, by the worker's handlers, so no worker may be running.
// Prints and records only ids, scores and pass/fail: never document text or model output.
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ChatAnswer, DocumentDto } from "@axiom/contracts";
import { createClient } from "@supabase/supabase-js";
import request from "supertest";
import { createApp } from "../src/app";
import { loadEnv } from "../src/config/env";
import { createPool } from "../src/infrastructure/db";
import { createBoss, createQueues, QUEUES } from "../src/infrastructure/queue";
import { NO_SESSION } from "../src/infrastructure/supabase";
import { createServiceClient } from "../src/repositories/service-client";
import { chatDeps, createChat } from "../src/services/chat-service";
import { createDocumentService, documentDeps } from "../src/services/document-service";
import { createIngestion, ingestionDeps } from "../src/services/ingestion-service";
import { createCaptureLogger, parseSse } from "../src/testing";
import { judge, renderBlock, upsertBlock, type CaseResult, type EvalCase, type Hit } from "./score";

const FLOORS = Array.from({ length: 9 }, (_, i) => Math.round((0.2 + i * 0.05) * 100) / 100);

// pnpm may pass the "--" separator through.
const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { floor: { type: "string" } },
});
process.loadEnvFile(new URL("../.env", import.meta.url));
const env = loadEnv(process.env);
const floor = values.floor === undefined ? env.RELEVANCE_FLOOR : Number(values.floor);
if (!(floor >= 0 && floor <= 1)) throw new Error("--floor must be a number from 0 to 1");

const say = (line: string) => void process.stdout.write(`${line}\n`);
const admin = createServiceClient(env);
const capture = createCaptureLogger();
const pool = createPool(env.DATABASE_URL, 3, capture.logger);
const boss = createBoss(pool, capture.logger, "worker");

// Records what retrieval returned for each question, through the existing injection point.
const realChat = chatDeps(env, capture.logger);
let lastHits: Hit[] = [];
const app = createApp({
  env,
  logger: capture.logger,
  documents: createDocumentService(documentDeps({ env, pool, boss, logger: capture.logger })),
  answerQuestion: createChat({
    ...realChat,
    relevanceFloor: floor,
    hybridSearch: async (db, args) => {
      const hits = await realChat.hybridSearch(db, args);
      lastHits = hits.map((h) => ({
        documentId: h.source.documentId,
        page: h.source.page,
        similarity: h.similarity,
        keywordScore: h.keywordScore,
      }));
      return hits;
    },
  }),
});
const ingestion = createIngestion(ingestionDeps({ env, pool, boss, logger: capture.logger }));

interface User {
  id: string;
  token: string;
}
const createdUserIds: string[] = [];

async function createUser(): Promise<User> {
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

const fixture = (name: string) => readFile(new URL(`../tests/fixtures/${name}`, import.meta.url));
const bearer = (user: User) => `Bearer ${user.token}`;

async function getDocument(user: User, id: string): Promise<DocumentDto> {
  const res = await request(app).get(`/api/v1/documents/${id}`).set("Authorization", bearer(user));
  if (res.status !== 200) throw new Error(`get document returned ${res.status}`);
  return DocumentDto.parse(res.body);
}

/** Runs the queued ingestion job as the worker would, and requires the document to end ready. */
async function ingestPending(user: User, id: string): Promise<void> {
  const versionId = (await getDocument(user, id)).pendingVersion?.id;
  const { rows } = await pool.query<{ state: string }>(
    "select state::text from pgboss.job where name = $1 and group_id = $2 and data->>'versionId' = $3",
    [QUEUES.ingestVersion, user.id, versionId],
  );
  if (rows[0]?.state !== "created") {
    throw new Error(
      "The ingestion job is gone or taken: stop any running worker (pnpm dev) and re-run.",
    );
  }
  await ingestion.ingest({ versionId });
  const after = await getDocument(user, id);
  if (after.status !== "ready") throw new Error(`document ${id} ended ${after.status}`);
}

async function upload(user: User, file: string, filename: string, path = ""): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/documents${path}`)
    .set("Authorization", bearer(user))
    .attach("file", await fixture(file), filename);
  if (res.status !== 202) throw new Error(`upload of ${file} returned ${res.status}`);
  const { id } = DocumentDto.parse(res.body);
  await ingestPending(user, id);
  return id;
}

async function ask(user: User, question: string) {
  lastHits = [];
  const seen = capture.entries().length;
  let res = await request(app)
    .post("/api/v1/chat")
    .set("Authorization", bearer(user))
    .send({ question });
  // ponytail: chat allows 10 per minute per user; one wait covers the 12 questions asked here.
  if (res.status === 429) {
    say("  (rate limited, waiting 61 s)");
    await sleep(61_000);
    res = await request(app)
      .post("/api/v1/chat")
      .set("Authorization", bearer(user))
      .send({ question });
  }
  if (res.status !== 200) throw new Error(`chat returned ${res.status}`);
  const last = parseSse(res.text).at(-1);
  if (last?.event !== "answer") throw new Error(`chat ended with ${last?.event ?? "nothing"}`);
  const finished = capture
    .entries()
    .slice(seen)
    .find((entry) => entry.msg === "chat finished");
  return {
    answer: ChatAnswer.parse(last.data),
    hits: lastHits,
    attempts: Number(finished?.attempts ?? 0),
  };
}

async function removeUsers(): Promise<string[]> {
  const problems: string[] = [];
  for (const id of createdUserIds) {
    const { rows } = await pool.query<{ name: string }>(
      "select name from storage.objects where bucket_id = 'documents' and name like $1 || '/%'",
      [id],
    );
    if (rows.length > 0) {
      const { error } = await admin.storage.from("documents").remove(rows.map((r) => r.name));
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
  return problems;
}

const cases = JSON.parse(
  await readFile(new URL("questions.json", import.meta.url), "utf8"),
) as EvalCase[];
const results: CaseResult[] = [];
await boss.start();
await createQueues(boss);
try {
  say(`Eval at RELEVANCE_FLOOR=${floor.toFixed(2)}: uploading and ingesting the fixtures…`);
  const a = await createUser();
  const b = await createUser();
  const aDocs = {
    pricing: await upload(a, "eval/pricing.pdf", "pricing.pdf"),
    policy: await upload(a, "eval/policy-v1.pdf", "leave-policy.pdf"),
    terms: await upload(a, "eval/injection.pdf", "service-terms.pdf"),
  };
  const bDocs = { handbook: await upload(b, "handbook.pdf", "handbook.pdf") };
  const ids = {
    a: { docs: aDocs, otherUserDocs: Object.values(bDocs) },
    b: { docs: bDocs, otherUserDocs: Object.values(aDocs) },
  };

  const run = async (phase: number) => {
    for (const evalCase of cases.filter((c) => c.phase === phase)) {
      const user = evalCase.user === "a" ? a : b;
      const result = judge(evalCase, await ask(user, evalCase.question), ids[evalCase.user]);
      results.push(result);
      say(
        `#${result.id} ${result.kind}: ${result.pass ? "PASS" : "FAIL"} ` +
          `(similarity ${result.bestSimilarity?.toFixed(3) ?? "none"}, keyword ${result.keywordHit}, ` +
          `rank ${result.hitRank ?? "-"}, attempts ${result.attempts}${result.reason ? `, ${result.reason}` : ""})`,
      );
    }
  };

  await run(1);
  say("Replacing the leave policy with version 2…");
  await upload(a, "eval/policy-v2.pdf", "leave-policy.pdf", `/${aDocs.policy}/versions`);
  await run(2);
  say("Deleting the service terms…");
  const deleted = await request(app)
    .delete(`/api/v1/documents/${aDocs.terms}`)
    .set("Authorization", bearer(a));
  if (deleted.status !== 204) throw new Error(`delete returned ${deleted.status}`);
  await run(3);

  results.sort((x, y) => x.id - y.id);
  const reportUrl = new URL("../../../docs/evaluation.md", import.meta.url);
  const body = renderBlock({
    date: new Date().toISOString().slice(0, 10),
    models: `${env.EMBEDDING_MODEL}, ${env.GENERATION_MODEL}, vision ${env.VISION_MODEL}`,
    floor,
    results,
    floors: FLOORS,
  });
  await writeFile(reportUrl, upsertBlock(await readFile(reportUrl, "utf8"), floor, body));
  say(`\n${body}\n\nWritten to docs/evaluation.md.`);
} finally {
  const problems = await removeUsers();
  await boss.stop();
  await pool.end();
  if (problems.length > 0) say(`Delete by hand: ${problems.join(", ")}`);
}
