import {
  ChatRequest,
  MAX_HISTORY_CHARS,
  type ChatAnswer,
  type ChatStatusEvent,
} from "@axiom/contracts";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api-response";
import { buildHistory, readAnswer } from "./chat";

const abstained: ChatAnswer = {
  status: "insufficient_evidence",
  reason: "no_relevant_sources",
  message: "I couldn't find that in your documents.",
  workspaceRevision: 3,
};
const searching: ChatStatusEvent = { stage: "searching", message: "Searching your documents" };

function sse(text: string) {
  return new Response(text, { headers: { "Content-Type": "text/event-stream" } });
}
const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

describe("readAnswer", () => {
  it("reports each status, then returns the answer", async () => {
    const statuses: ChatStatusEvent[] = [];
    const answer = await readAnswer(
      sse(event("status", searching) + event("answer", abstained)),
      (s) => statuses.push(s),
    );
    expect(statuses).toEqual([searching]);
    expect(answer).toEqual(abstained);
  });

  it("turns an error event into an ApiError", async () => {
    const envelope = {
      error: { code: "UPSTREAM_UNAVAILABLE", message: "Try later", requestId: "r1" },
    };
    const err = await readAnswer(sse(event("error", envelope)), () => {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "UPSTREAM_UNAVAILABLE", message: "Try later" });
  });

  it("turns a JSON error sent before the stream into an ApiError", async () => {
    const res = Response.json(
      { error: { code: "RATE_LIMITED", message: "Slow down", requestId: "r2" } },
      { status: 429 },
    );
    await expect(readAnswer(res, () => {})).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });
  });

  it("says the answer was cut off when the stream ends without one", async () => {
    await expect(readAnswer(sse(event("status", searching)), () => {})).rejects.toThrow(
      "The answer was cut off. Ask again.",
    );
  });

  it("rejects an answer that breaks the contract", async () => {
    const err = await readAnswer(sse(event("answer", { status: "answered" })), () => {}).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
  });
});

describe("buildHistory", () => {
  const turn = (n: number, size = 10) => ({ question: `q${n}`, answer: "a".repeat(size) });

  it("keeps the newest three turns", () => {
    expect(buildHistory([turn(1), turn(2), turn(3), turn(4)]).map((t) => t.question)).toEqual([
      "q2",
      "q3",
      "q4",
    ]);
  });

  it("drops the oldest turns to stay within the character limit", () => {
    const history = buildHistory([turn(1, 1500), turn(2, 1500), turn(3, 1500)]);
    expect(history.map((t) => t.question)).toEqual(["q2", "q3"]);
  });

  it("shortens a single answer that is too long on its own", () => {
    const history = buildHistory([turn(1, 9000)]);
    expect(history.map((t) => t.question)).toEqual(["q1"]);
    expect(history[0]?.answer.length).toBe(MAX_HISTORY_CHARS - "q1".length);
  });

  it("always makes a valid request", () => {
    const history = buildHistory([turn(1, 3000), turn(2, 3000), turn(3, 5000), turn(4, 1)]);
    expect(ChatRequest.safeParse({ question: "next", history }).success).toBe(true);
  });
});
