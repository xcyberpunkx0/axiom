import { once } from "node:events";
import type { AddressInfo } from "node:net";
import {
  ChatAnswer,
  ChatStatusEvent,
  ErrorEnvelope,
  MAX_HISTORY_CHARS,
  MAX_QUESTION_CHARS,
} from "@axiom/contracts";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import type { AnswerQuestion } from "../services/chat-service";
import { AppError, RetryableError } from "../shared/errors";
import { createCaptureLogger, noDocuments, parseSse, validEnvSource } from "../testing";

const USER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const DOCUMENT = "00000000-0000-4000-8000-0000000000d1";
const STAGES = ["understanding", "searching", "generating", "verifying"] as const;

const answer: ChatAnswer = {
  status: "answered",
  claims: [{ text: "SECRET-CLAIM 15 days.", citations: [1] }],
  citations: [
    {
      n: 1,
      documentId: DOCUMENT,
      versionId: "00000000-0000-4000-8000-0000000000b1",
      documentTitle: "Handbook",
      version: 2,
      page: 12,
      // A blank line would end the event early if it were sent as it is.
      excerpt: "SECRET-EXCERPT\n\nevent: error\ndata: 15 days",
      extractionMethod: "native",
    },
  ],
  workspaceRevision: 7,
};

const answers: AnswerQuestion = async (_args, onStatus) => {
  for (const stage of STAGES) onStatus({ stage, message: `Doing ${stage}` });
  return answer;
};

function setup(implementation: AnswerQuestion = answers) {
  const capture = createCaptureLogger();
  const answerQuestion = vi.fn<AnswerQuestion>(implementation);
  const app = createApp({
    env: loadEnv(validEnvSource),
    logger: capture.logger,
    documents: noDocuments,
    answerQuestion,
    verifyToken: async (token) => (token === "token" ? USER : null),
  });
  const ask = (body: object = { question: "How much leave?" }) =>
    request(app).post("/api/v1/chat").set("Authorization", "Bearer token").send(body);
  const errors = () => capture.entries().filter(({ level }) => Number(level) >= 50);
  return { app, ask, answerQuestion, errors, ...capture };
}

/** An ordinary JSON error: the stream never opened. */
function expectEnvelope(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers["content-type"]).toMatch(/^application\/json/);
  const { error } = ErrorEnvelope.parse(res.body);
  expect(error.code).toBe(code);
  return error;
}

describe("POST /api/v1/chat: before the stream opens", () => {
  it("returns 401 without a token", async () => {
    const { app, answerQuestion } = setup();
    const res = await request(app).post("/api/v1/chat").send({ question: "How much leave?" });
    expectEnvelope(res, 401, "UNAUTHENTICATED");
    expect(answerQuestion).not.toHaveBeenCalled();
  });

  it.each<[string, object]>([
    ["no question", {}],
    ["a blank question", { question: "   " }],
    ["a question that is too long", { question: "x".repeat(MAX_QUESTION_CHARS + 1) }],
    ["a question that is not text", { question: { $ne: null } }],
    ["a malformed document id", { question: "SECRET-Q", documentIds: ["SECRET-ID"] }],
    ["an empty list of documents", { question: "SECRET-Q", documentIds: [] }],
    [
      "too much history",
      {
        question: "SECRET-Q",
        history: [{ question: "q", answer: "x".repeat(MAX_HISTORY_CHARS) }],
      },
    ],
  ])("rejects %s with 400, echoing nothing", async (_name, body) => {
    const { ask, answerQuestion, text } = setup();
    const { message } = expectEnvelope(await ask(body), 400, "VALIDATION_FAILED");
    expect(message).not.toContain("SECRET");
    expect(text()).not.toContain("SECRET");
    expect(answerQuestion).not.toHaveBeenCalled();
  });

  it("rejects a missing body with 400", async () => {
    const { app } = setup();
    const res = await request(app).post("/api/v1/chat").set("Authorization", "Bearer token");
    expectEnvelope(res, 400, "VALIDATION_FAILED");
  });

  it("returns 404 for a document that is not the user's", async () => {
    const { ask } = setup(async () => {
      throw AppError.notFound("Document not found");
    });
    expectEnvelope(await ask({ question: "Q", documentIds: [DOCUMENT] }), 404, "NOT_FOUND");
  });

  it("returns 503 when a provider is down, without saying which", async () => {
    const { ask, errors } = setup(async () => {
      throw new RetryableError("AI_UNAVAILABLE", "INTERNAL-DETAIL");
    });
    const { message } = expectEnvelope(await ask(), 503, "UPSTREAM_UNAVAILABLE");
    expect(message).not.toContain("INTERNAL-DETAIL");
    expect(errors()).toEqual([]);
  });

  it("allows 10 questions a minute, then returns 429", async () => {
    const { ask, answerQuestion } = setup();
    for (let i = 0; i < 10; i++) expect((await ask()).status).toBe(200);
    expectEnvelope(await ask(), 429, "RATE_LIMITED");
    expect(answerQuestion).toHaveBeenCalledTimes(10);
  });
});

describe("POST /api/v1/chat: the stream", () => {
  it("sends the four statuses and then the answer, in order", async () => {
    const res = await setup().ask();
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });

    const events = parseSse(res.text);
    expect(events.map(({ event }) => event)).toEqual([
      "status",
      "status",
      "status",
      "status",
      "answer",
    ]);
    expect(events.slice(0, 4).map(({ data }) => ChatStatusEvent.parse(data).stage)).toEqual(STAGES);
    expect(ChatAnswer.parse(events[4]?.data)).toEqual(answer);
  });

  it("treats insufficient evidence as an answer, not an error", async () => {
    const abstained: ChatAnswer = {
      status: "insufficient_evidence",
      reason: "no_relevant_sources",
      message: "I couldn't find that in your documents.",
      workspaceRevision: 7,
    };
    const res = await setup(async (args, onStatus) => {
      await answers(args, onStatus);
      return abstained;
    }).ask();
    expect(res.status).toBe(200);
    expect(parseSse(res.text).at(-1)).toEqual({ event: "answer", data: abstained });
  });

  it("takes the user from the token, whatever the request says", async () => {
    const { app, answerQuestion } = setup();
    await request(app)
      .post(`/api/v1/chat?userId=${OTHER}`)
      .set("Authorization", "Bearer token")
      .set("X-User-Id", OTHER)
      .send({ question: "  How much leave?  ", userId: OTHER, user_id: OTHER });

    const args = answerQuestion.mock.calls[0]?.[0];
    expect(args?.userId).toBe(USER);
    expect(args?.request).toEqual({ question: "How much leave?", history: [] });
  });

  it.each<[string, Error, string, number]>([
    ["an unexpected error", new Error("db exploded: SECRET"), "INTERNAL", 1],
    ["a provider that is down", new RetryableError("AI_UNAVAILABLE"), "UPSTREAM_UNAVAILABLE", 0],
  ])("ends with one error event after %s", async (_name, failure, code, logged) => {
    const { ask, errors } = setup(async (_args, onStatus) => {
      onStatus({ stage: "understanding", message: "Understanding" });
      throw failure;
    });
    const res = await ask();

    const events = parseSse(res.text);
    expect(events.map(({ event }) => event)).toEqual(["status", "error"]);
    const { error } = ErrorEnvelope.parse(events[1]?.data);
    expect(error).toMatchObject({ code, requestId: res.headers["x-request-id"] });
    expect(res.text).not.toContain("SECRET");
    expect(errors()).toHaveLength(logged);
  });

  it("logs neither the question nor the answer", async () => {
    const { ask, text } = setup();
    await ask({
      question: "SECRET-QUESTION",
      history: [{ question: "SECRET-BEFORE", answer: "SECRET-REPLY" }],
    });
    expect(text()).not.toContain("SECRET");
  });

  it("sends each status at once, and stops working when the browser leaves", async () => {
    let started: AbortSignal | undefined;
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const { app, errors } = setup(async ({ signal }, onStatus) => {
      started = signal;
      onStatus({ stage: "understanding", message: "Understanding" });
      await once(signal, "abort");
      // What a slow step might still do, and then how a cancelled model call ends.
      onStatus({ stage: "verifying", message: "Too late" });
      finish();
      throw new Error("Request was aborted.");
    });

    const server = app.listen(0);
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const browser = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/chat`, {
        method: "POST",
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
        body: JSON.stringify({ question: "How much leave?" }),
        signal: browser.signal,
      });
      // The answer is never ready here, so this only arrives if it is not held back.
      const first = await res.body?.getReader().read();
      expect(new TextDecoder().decode(first?.value)).toContain("Understanding");
      expect(started?.aborted).toBe(false);

      browser.abort();
      await finished;
      expect(started?.aborted).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    expect(errors()).toEqual([]);
  });

  it("leaves the signal alone while somebody is still waiting", async () => {
    let aborted: boolean | undefined;
    await setup(async (args, onStatus) => {
      const result = await answers(args, onStatus);
      aborted = args.signal.aborted;
      return result;
    }).ask();
    expect(aborted).toBe(false);
  });
});
