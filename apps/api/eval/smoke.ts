/**
 * Production smoke test. Public inputs only: no service-role key, no database access.
 * Prints step names, PASS/FAIL and timings; never document text, model output or credentials.
 *
 *   SMOKE_WEB_URL=… SMOKE_API_URL=… SMOKE_SUPABASE_URL=… SMOKE_PUBLISHABLE_KEY=… pnpm smoke
 *
 * The throwaway account stays in Supabase Auth (deleting it needs the service role); its document is deleted.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  ChatAnswer,
  DocumentDto,
  DocumentFileResponse,
  DocumentListResponse,
} from "@axiom/contracts";
import { z } from "zod";

const env = z
  .object({
    SMOKE_WEB_URL: z.url(),
    SMOKE_API_URL: z.url(),
    SMOKE_SUPABASE_URL: z.url(),
    SMOKE_PUBLISHABLE_KEY: z.string().min(1),
  })
  .parse(process.env);
const web = new URL(env.SMOKE_WEB_URL).origin;
const api = `${new URL(env.SMOKE_API_URL).origin}/api/v1`;
const supabase = new URL(env.SMOKE_SUPABASE_URL).origin;

const say = (line: string) => void process.stdout.write(`${line}\n`);
const QUESTION = "How many days of annual leave do employees get?";
const READY_TIMEOUT_MS = 3 * 60_000;

let failures = 0;
async function step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  const started = performance.now();
  try {
    const result = await run();
    say(`PASS  ${name}  (${Math.round(performance.now() - started)} ms)`);
    return result;
  } catch (err) {
    failures += 1;
    say(`FAIL  ${name}  (${Math.round(performance.now() - started)} ms): ${String(err)}`);
    return undefined;
  }
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** On failure, reports only the status and the API's machine-readable error code. */
async function expectStatus(res: Response, status: number): Promise<Response> {
  if (res.status !== status) {
    const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw new Error(`expected HTTP ${status}, got ${res.status} ${body?.error?.code ?? ""}`.trim());
  }
  return res;
}

function preflight(origin: string) {
  return fetch(`${api}/documents`, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization",
    },
  });
}

/** The API streams Server-Sent Events; the last `answer` event is the result. */
async function ask(token: string): Promise<ChatAnswer> {
  const res = await expectStatus(
    await fetch(`${api}/chat`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question: QUESTION }),
    }),
    200,
  );
  const blocks = (await res.text()).split("\n\n");
  check(!blocks.some((b) => b.startsWith("event: error")), "the stream ended with an error event");
  const answer = blocks.findLast((b) => b.startsWith("event: answer"));
  check(answer !== undefined, "no answer event in the stream");
  return ChatAnswer.parse(JSON.parse(answer.slice(answer.indexOf("data: ") + 6)));
}

async function main() {
  say(`web ${web}\napi ${api}`);

  await step("web /login returns 200", async () => {
    await expectStatus(await fetch(`${web}/login`), 200);
  });
  await step("CORS allows the web origin", async () => {
    const res = await preflight(web);
    check(res.ok, `preflight HTTP ${res.status}`);
    check(res.headers.get("access-control-allow-origin") === web, "allow-origin does not match");
  });
  await step("CORS refuses another origin", async () => {
    const res = await preflight("https://not-axiom.example.com");
    check(res.headers.get("access-control-allow-origin") === null, "another origin was allowed");
  });

  const token = await step("sign up returns a session", async () => {
    const res = await expectStatus(
      await fetch(`${supabase}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: env.SMOKE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          email: `axiom-smoke-${randomUUID()}@example.com`,
          password: randomBytes(18).toString("base64url"),
        }),
      }),
      200,
    );
    return z.object({ access_token: z.string().min(1) }).parse(await res.json()).access_token;
  });
  if (!token) return;
  const auth = { Authorization: `Bearer ${token}` };

  let documentId: string | undefined;
  try {
    documentId = await step("upload policy-v1.pdf returns 202", async () => {
      const pdf = await readFile(new URL("../tests/fixtures/eval/policy-v1.pdf", import.meta.url));
      const form = new FormData();
      form.append("file", new Blob([pdf], { type: "application/pdf" }), "policy-v1.pdf");
      const res = await expectStatus(
        await fetch(`${api}/documents`, { method: "POST", headers: auth, body: form }),
        202,
      );
      return DocumentDto.parse(await res.json()).id;
    });
    if (!documentId) return;

    const ready = await step("document reaches ready", async () => {
      const deadline = Date.now() + READY_TIMEOUT_MS;
      for (;;) {
        const res = await expectStatus(
          await fetch(`${api}/documents/${documentId}`, { headers: auth }),
          200,
        );
        const doc = DocumentDto.parse(await res.json());
        if (doc.status === "ready") return doc;
        check(doc.status === "processing", `status became ${doc.status}`);
        check(Date.now() < deadline, "not ready after 3 minutes");
        await new Promise((r) => setTimeout(r, 3000));
      }
    });
    if (!ready) return;

    const answer = await step("answer says 15 and cites version 1", async () => {
      const result = await ask(token);
      check(result.status === "answered", `status ${result.status}`);
      check(
        result.claims.some((c) => /\b15\b/.test(c.text)),
        "no claim contains 15",
      );
      check(
        result.citations.every((c) => c.documentId === documentId && c.version === 1),
        "a citation is not to version 1 of the uploaded document",
      );
      return result;
    });

    const citation = answer?.status === "answered" ? answer.citations[0] : undefined;
    if (citation) {
      await step("source link opens the PDF", async () => {
        const query = new URLSearchParams({
          versionId: citation.versionId,
          page: String(citation.page),
        });
        const res = await expectStatus(
          await fetch(`${api}/documents/${documentId}/file?${query}`, { headers: auth }),
          200,
        );
        const file = await fetch(DocumentFileResponse.parse(await res.json()).url);
        check(file.ok, `signed URL HTTP ${file.status}`);
        const head = new TextDecoder().decode((await file.arrayBuffer()).slice(0, 5));
        check(head === "%PDF-", "signed URL is not a PDF");
      });
    }

    const deleted = await step("delete returns 204 and the list is empty", async () => {
      await expectStatus(
        await fetch(`${api}/documents/${documentId}`, { method: "DELETE", headers: auth }),
        204,
      );
      const res = await expectStatus(await fetch(`${api}/documents`, { headers: auth }), 200);
      check(DocumentListResponse.parse(await res.json()).documents.length === 0, "list not empty");
      return true;
    });
    if (deleted) documentId = undefined;

    await step("asking again abstains", async () => {
      const result = await ask(token);
      check(result.status === "insufficient_evidence", `status ${result.status}`);
    });
  } finally {
    // A failed run must not leave the document behind.
    if (documentId) {
      await fetch(`${api}/documents/${documentId}`, { method: "DELETE", headers: auth }).catch(
        () => undefined,
      );
    }
  }
}

await main();
say(failures === 0 ? "\nSMOKE: ALL PASS" : `\nSMOKE: ${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
