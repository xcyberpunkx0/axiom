import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ChatAnswer,
  ChatRequest,
  GroundedAnswer,
  GroundedAnswerOutput,
  MAX_HISTORY_CHARS,
  MAX_QUESTION_CHARS,
} from "./chat";

const evidence = { sourceId: "S1", quote: "Employees receive 15 days of annual leave." };
const claim = { text: "You get 15 days of annual leave.", evidence: [evidence] };

// Compile-time check: anything that passes the business rules is also a valid
// provider output, so the two schemas cannot drift apart structurally.
const _assignable: GroundedAnswerOutput = {} as GroundedAnswer;
void _assignable;

describe("GroundedAnswer", () => {
  it("accepts an answered response with evidence", () => {
    expect(GroundedAnswer.safeParse({ status: "answered", claims: [claim] }).success).toBe(true);
  });

  it("accepts insufficient_evidence with no claims", () => {
    const input = { status: "insufficient_evidence", claims: [] };
    expect(GroundedAnswer.safeParse(input).success).toBe(true);
  });

  it.each([
    ["answered with no claims", { status: "answered", claims: [] }],
    ["insufficient_evidence with claims", { status: "insufficient_evidence", claims: [claim] }],
    ["a claim without evidence", { status: "answered", claims: [{ ...claim, evidence: [] }] }],
    [
      "more than 4 evidence items",
      { status: "answered", claims: [{ ...claim, evidence: Array(5).fill(evidence) }] },
    ],
    [
      "a malformed sourceId",
      { status: "answered", claims: [{ ...claim, evidence: [{ ...evidence, sourceId: "s1" }] }] },
    ],
    [
      "a quote longer than 400 chars",
      {
        status: "answered",
        claims: [{ ...claim, evidence: [{ ...evidence, quote: "x".repeat(401) }] }],
      },
    ],
    [
      "an empty quote",
      { status: "answered", claims: [{ ...claim, evidence: [{ ...evidence, quote: "" }] }] },
    ],
    ["an empty claim text", { status: "answered", claims: [{ ...claim, text: "" }] }],
    ["more than 12 claims", { status: "answered", claims: Array(13).fill(claim) }],
    ["an unknown status", { status: "maybe", claims: [] }],
  ])("rejects %s", (_name, input) => {
    expect(GroundedAnswer.safeParse(input).success).toBe(false);
  });
});

describe("GroundedAnswerOutput (provider-safe)", () => {
  type JsonSchema = {
    type?: string;
    properties?: Record<string, JsonSchema>;
    required?: string[];
    additionalProperties?: unknown;
    items?: JsonSchema;
  };

  function collectObjects(schema: JsonSchema, out: JsonSchema[] = []): JsonSchema[] {
    if (schema.type === "object") out.push(schema);
    for (const child of Object.values(schema.properties ?? {})) collectObjects(child, out);
    if (schema.items) collectObjects(schema.items, out);
    return out;
  }

  const jsonSchema = z.toJSONSchema(GroundedAnswerOutput) as JsonSchema;

  it("requires every field and closes every object", () => {
    const objects = collectObjects(jsonSchema);
    expect(objects).toHaveLength(3);
    for (const obj of objects) {
      expect(obj.required?.toSorted()).toEqual(Object.keys(obj.properties ?? {}).toSorted());
      expect(obj.additionalProperties).toBe(false);
    }
  });

  it("uses no keywords strict mode may reject", () => {
    const text = JSON.stringify(jsonSchema);
    for (const keyword of ["minLength", "maxLength", "pattern", "anyOf", "oneOf"]) {
      expect(text).not.toContain(`"${keyword}"`);
    }
  });

  it("accepts output that GroundedAnswer then rejects (business rules apply after)", () => {
    const raw = { status: "answered", claims: [] };
    expect(GroundedAnswerOutput.safeParse(raw).success).toBe(true);
    expect(GroundedAnswer.safeParse(raw).success).toBe(false);
  });
});

describe("ChatRequest", () => {
  it("trims the question and defaults history to []", () => {
    const parsed = ChatRequest.parse({ question: "  What is the fee?  " });
    expect(parsed).toEqual({ question: "What is the fee?", history: [] });
  });

  it("accepts a question at the length limit", () => {
    expect(ChatRequest.safeParse({ question: "x".repeat(MAX_QUESTION_CHARS) }).success).toBe(true);
  });

  it("accepts history exactly at the character cap", () => {
    const history = [{ question: "a", answer: "b".repeat(MAX_HISTORY_CHARS - 1) }];
    expect(ChatRequest.safeParse({ question: "q", history }).success).toBe(true);
  });

  it.each([
    ["an empty question", { question: "" }],
    ["a whitespace-only question", { question: "   \n\t " }],
    ["a question over the limit", { question: "x".repeat(MAX_QUESTION_CHARS + 1) }],
    ["a non-uuid document id", { question: "q", documentIds: ["not-a-uuid"] }],
    ["an empty documentIds array", { question: "q", documentIds: [] }],
    [
      "more than 3 history turns",
      { question: "q", history: Array(4).fill({ question: "a", answer: "b" }) },
    ],
    [
      "history over the character cap",
      { question: "q", history: [{ question: "a", answer: "b".repeat(MAX_HISTORY_CHARS) }] },
    ],
    [
      "a history turn with an empty question",
      { question: "q", history: [{ question: "", answer: "b" }] },
    ],
  ])("rejects %s", (_name, input) => {
    expect(ChatRequest.safeParse(input).success).toBe(false);
  });
});

describe("ChatAnswer", () => {
  const citation = {
    n: 1,
    documentId: "0b6b8f0e-4a4b-4c47-9d0b-5d3f6f1f8a11",
    versionId: "6f1c7a2e-2b8d-4d1a-8e57-0a9f3c2b1d44",
    documentTitle: "Leave Policy",
    version: 2,
    page: 12,
    excerpt: "Employees receive 22 days of annual leave.",
    extractionMethod: "native",
  };
  const answered = {
    status: "answered",
    claims: [{ text: "22 days.", citations: [1] }],
    citations: [citation],
  };
  const abstained = {
    status: "insufficient_evidence",
    reason: "no_relevant_sources",
    message: "I couldn't find that in your documents.",
  };

  it("requires workspaceRevision on both branches", () => {
    expect(ChatAnswer.safeParse(answered).success).toBe(false);
    expect(ChatAnswer.safeParse(abstained).success).toBe(false);
    expect(ChatAnswer.safeParse({ ...answered, workspaceRevision: 3 }).success).toBe(true);
    expect(ChatAnswer.safeParse({ ...abstained, workspaceRevision: 3 }).success).toBe(true);
  });

  it("can name the documents an answer did not check", () => {
    const withDocument = (status: string) => ({
      ...answered,
      workspaceRevision: 1,
      unavailableDocuments: [{ id: citation.documentId, title: "Handbook.pdf", status }],
    });
    expect(ChatAnswer.parse(withDocument("updating"))).toEqual(withDocument("updating"));
    expect(ChatAnswer.safeParse(withDocument("ready")).success).toBe(false);
  });

  it("rejects an answered claim with no citations", () => {
    const answer = {
      ...answered,
      claims: [{ text: "22 days.", citations: [] }],
      workspaceRevision: 1,
    };
    expect(ChatAnswer.safeParse(answer).success).toBe(false);
  });

  it("rejects an unknown abstain reason", () => {
    const answer = { ...abstained, reason: "model_refused", workspaceRevision: 1 };
    expect(ChatAnswer.safeParse(answer).success).toBe(false);
  });
});
