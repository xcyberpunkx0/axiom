import type {
  ChatRequest,
  DocumentDto,
  DocumentStatus,
  GroundedAnswerOutput,
} from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { GenerationProvider } from "../infrastructure/openai";
import type { SearchHit } from "../repositories/search-repository";
import { RetryableError } from "../shared/errors";
import { createCaptureLogger } from "../testing";
import { createChat, type ChatDeps } from "./chat-service";

const USER = "00000000-0000-4000-8000-00000000000a";
const HANDBOOK = "00000000-0000-4000-8000-0000000000d1";
const PAYROLL = "00000000-0000-4000-8000-0000000000d2";
const FOREIGN = "00000000-0000-4000-8000-0000000000d9";
const VERSION = "00000000-0000-4000-8000-0000000000b1";
const REVISION = 7;
const FLOOR = 0.3;
const db = {} as SupabaseClient;

const CONTENT = "Employees receive 15 days of annual leave. SECRET-CHUNK";

const quoting = (quote: string): GroundedAnswerOutput => ({
  status: "answered",
  claims: [{ text: "SECRET-CLAIM 15 days.", evidence: [{ sourceId: "S1", quote }] }],
});
const good = quoting("Employees receive 15 days of annual leave");
const bad = quoting("Employees receive 5 days of annual leave");
const insufficient: GroundedAnswerOutput = { status: "insufficient_evidence", claims: [] };

function document(id: string, title: string, status: DocumentStatus): DocumentDto {
  return {
    id,
    title,
    status,
    activeVersion: null,
    pendingVersion: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function hit(scores: Partial<Pick<SearchHit, "similarity" | "keywordScore">> = {}): SearchHit {
  return {
    source: {
      documentId: HANDBOOK,
      versionId: VERSION,
      documentTitle: "Handbook.pdf",
      version: 2,
      page: 12,
      content: CONTENT,
      extractionMethod: "native",
    },
    similarity: 0.8,
    keywordScore: null,
    ...scores,
  };
}

/** `answers` are the model's successive replies to the answering call; null is an unusable one. */
function setup({
  answers = [good] as (GroundedAnswerOutput | null)[],
  rewritten = { question: "How much annual leave do managers get?" } as { question: string } | null,
  hits = [hit()],
  documents = [document(HANDBOOK, "Handbook.pdf", "ready")],
  stillActive = true,
} = {}) {
  const inputs: Record<"rewrite" | "answer", string[]> = { rewrite: [], answer: [] };
  const signals: (AbortSignal | undefined)[] = [];
  const replies = [...answers];
  const generate = vi.fn<GenerationProvider["generate"]>(
    async ({ purpose, input, schema, signal }) => {
      inputs[purpose].push(input);
      signals.push(signal);
      const reply = purpose === "rewrite" ? rewritten : replies.shift();
      if (reply === undefined) throw new Error("the model was called too often");
      // The real provider only returns what fits the schema it was given.
      return reply === null ? null : schema.parse(reply);
    },
  );
  const deps = {
    relevanceFloor: FLOOR,
    listDocuments: vi.fn<ChatDeps["listDocuments"]>(async () => documents),
    getWorkspaceRevision: vi.fn<ChatDeps["getWorkspaceRevision"]>(async () => REVISION),
    hybridSearch: vi.fn<ChatDeps["hybridSearch"]>(async () => hits),
    versionsStillActive: vi.fn<ChatDeps["versionsStillActive"]>(async () => stillActive),
    embedder: { embed: vi.fn<ChatDeps["embedder"]["embed"]>(async () => [[0.1, 0.2]]) },
    generator: { generate: generate as GenerationProvider["generate"] },
  };
  const { logger, text, entries } = createCaptureLogger();
  const chat = createChat({ ...deps, logger });
  const stages: string[] = [];
  const ask = (request: Partial<ChatRequest> = {}, signal = new AbortController().signal) =>
    chat(
      {
        userId: USER,
        db,
        request: { question: "How much SECRET-QUESTION leave?", history: [], ...request },
        signal,
      },
      ({ stage }) => stages.push(stage),
    );
  return { ask, ...deps, generate, inputs, signals, stages, logged: text, entries };
}

const history = [{ question: "How much leave?", answer: "SECRET-HISTORY You get 99 days." }];

describe("an answer", () => {
  it("cites the page and quotes the document's own words", async () => {
    const { ask, stages, versionsStillActive } = setup();

    expect(await ask()).toEqual({
      status: "answered",
      claims: [{ text: "SECRET-CLAIM 15 days.", citations: [1] }],
      citations: [
        {
          n: 1,
          documentId: HANDBOOK,
          versionId: VERSION,
          documentTitle: "Handbook.pdf",
          version: 2,
          page: 12,
          excerpt: "Employees receive 15 days of annual leave",
          extractionMethod: "native",
        },
      ],
      workspaceRevision: REVISION,
    });
    expect(stages).toEqual(["understanding", "searching", "generating", "verifying"]);
    expect(versionsStillActive).toHaveBeenCalledWith(db, [VERSION]);
  });

  it("reads and searches as the user, within the documents they chose", async () => {
    const { ask, listDocuments, getWorkspaceRevision, hybridSearch, embedder } = setup();
    await ask({ question: "How much leave?", documentIds: [HANDBOOK] });

    expect(listDocuments).toHaveBeenCalledWith(db, USER);
    expect(getWorkspaceRevision).toHaveBeenCalledWith(db, USER);
    expect(embedder.embed).toHaveBeenCalledWith(["How much leave?"]);
    expect(hybridSearch).toHaveBeenCalledWith(db, {
      question: "How much leave?",
      embedding: [0.1, 0.2],
      documentIds: [HANDBOOK],
    });
  });

  it("reads the revision before searching, so a change made meanwhile is noticed", async () => {
    const { ask, getWorkspaceRevision, hybridSearch } = setup();
    await ask();
    expect(getWorkspaceRevision.mock.invocationCallOrder[0]).toBeLessThan(
      hybridSearch.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("numbers the sources in the order they were found", async () => {
    const second = hit();
    second.source.content = "Travel is paid.";
    const { ask, inputs } = setup({ hits: [hit(), second] });
    await ask();
    expect(inputs.answer[0]).toMatch(
      /<source id="S1"[^]*SECRET-CHUNK[^]*<source id="S2"[^]*Travel/,
    );
  });

  it("names the documents in scope that were not checked", async () => {
    const { ask } = setup({
      documents: [
        document(HANDBOOK, "Handbook.pdf", "ready"),
        document(PAYROLL, "Payroll.pdf", "updating"),
      ],
    });
    expect(await ask()).toMatchObject({
      status: "answered",
      unavailableDocuments: [{ id: PAYROLL, title: "Payroll.pdf", status: "updating" }],
    });
  });

  it("does not name one the user left out", async () => {
    const { ask } = setup({
      documents: [
        document(HANDBOOK, "Handbook.pdf", "ready"),
        document(PAYROLL, "Payroll.pdf", "updating"),
      ],
    });
    expect(await ask({ documentIds: [HANDBOOK] })).not.toHaveProperty("unavailableDocuments");
  });
});

describe("the relevance gate", () => {
  it.each([
    ["nothing was found", []],
    ["everything is below the floor", [hit({ similarity: 0.29 }), hit({ similarity: 0.1 })]],
  ])("abstains without calling the model when %s", async (_name, hits) => {
    const { ask, generate, stages } = setup({ hits });

    expect(await ask()).toEqual({
      status: "insufficient_evidence",
      reason: "no_relevant_sources",
      message: "I couldn't find that in your documents.",
      workspaceRevision: REVISION,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(stages).toEqual(["understanding", "searching"]);
  });

  it.each([
    ["at the floor", [hit({ similarity: FLOOR })]],
    ["below it, with a keyword hit", [hit({ similarity: 0.1, keywordScore: 0.01 })]],
    ["found by keyword only", [hit({ similarity: null, keywordScore: 0.01 })]],
    ["below it, but not the best one", [hit({ similarity: 0.1 }), hit({ similarity: 0.5 })]],
  ])("lets through a passage %s", async (_name, hits) => {
    const { ask, generate } = setup({ hits });
    expect(await ask()).toMatchObject({ status: "answered" });
    expect(generate).toHaveBeenCalledOnce();
  });
});

describe("verification", () => {
  const noEvidence = { ...good, claims: [{ text: "15 days.", evidence: [] }] };
  const tooMuchEvidence = {
    ...good,
    claims: [{ text: "15 days.", evidence: Array(5).fill(good.claims[0]?.evidence[0]) }],
  };

  it.each([
    ["a quote that is not in the source", bad],
    ["an unusable reply", null],
    ["a claim without evidence", noEvidence],
    ["more evidence than allowed", tooMuchEvidence],
    ["an abstention that also makes claims", { ...good, status: "insufficient_evidence" as const }],
  ])("tries once more after %s, saying what was wrong", async (_name, first) => {
    const { ask, inputs, stages } = setup({ answers: [first, good] });
    expect(await ask()).toMatchObject({ status: "answered" });
    expect(inputs.answer).toHaveLength(2);
    expect(inputs.answer[0]).not.toContain("rejected");
    expect(inputs.answer[1]).toContain("Your previous answer was rejected:");
    expect(stages.at(-1)).toBe("verifying");
  });

  it.each([
    ["a bad quote", bad],
    ["an unusable reply", null],
    ["a claim without evidence", noEvidence],
  ])("abstains after %s twice", async (_name, reply) => {
    const { ask, generate } = setup({ answers: [reply, reply] });
    expect(await ask()).toEqual({
      status: "insufficient_evidence",
      reason: "verification_failed",
      message: "I found related passages but couldn't verify an answer against them.",
      workspaceRevision: REVISION,
    });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("never drops only the bad claim", async () => {
    const mixed = { ...good, claims: [...good.claims, ...bad.claims] };
    expect(await setup({ answers: [mixed, mixed] }).ask()).toMatchObject({
      reason: "verification_failed",
    });
  });

  it("takes the model's word that the sources do not answer, without a second try", async () => {
    const { ask, generate } = setup({ answers: [insufficient] });
    expect(await ask()).toMatchObject({ reason: "no_relevant_sources" });
    expect(generate).toHaveBeenCalledOnce();
  });

  it("discards an answer whose document changed meanwhile", async () => {
    expect(await setup({ stillActive: false }).ask()).toEqual({
      status: "insufficient_evidence",
      reason: "sources_changed",
      message: "Your documents changed while I was answering. Please ask again.",
      workspaceRevision: REVISION,
    });
  });
});

describe("a document that is not ready", () => {
  const found = "I couldn't find that in the documents I could check.";

  it.each<[DocumentStatus, string]>([
    ["processing", "is still being updated"],
    ["updating", "is still being updated"],
    ["failed", "couldn't be processed"],
    ["update_failed", "couldn't be processed"],
  ])("is named when nothing was found and it is %s", async (status, why) => {
    for (const options of [{ hits: [] }, { answers: [insufficient] }]) {
      const { ask } = setup({
        ...options,
        documents: [document(HANDBOOK, "Handbook.pdf", status)],
      });
      expect(await ask()).toMatchObject({
        reason: "documents_unavailable",
        message: `${found} "Handbook.pdf" ${why}, so it wasn't checked.`,
      });
    }
  });

  it("is named together with the others", async () => {
    const { ask } = setup({
      hits: [],
      documents: [
        document(HANDBOOK, "A.pdf", "updating"),
        document(PAYROLL, "B.pdf", "processing"),
        document(FOREIGN, "C.pdf", "failed"),
      ],
    });
    expect(await ask()).toMatchObject({
      message: `${found} "A.pdf" and "B.pdf" are still being updated, so they weren't checked. "C.pdf" couldn't be processed, so it wasn't checked.`,
    });
  });

  it("is not named when the user left it out", async () => {
    const { ask } = setup({
      hits: [],
      documents: [
        document(HANDBOOK, "Handbook.pdf", "ready"),
        document(PAYROLL, "Payroll.pdf", "updating"),
      ],
    });
    expect(await ask({ documentIds: [HANDBOOK] })).toMatchObject({
      reason: "no_relevant_sources",
      message: "I couldn't find that in your documents.",
    });
  });

  it("is added when an answer could not be verified", async () => {
    const { ask } = setup({
      answers: [bad, bad],
      documents: [document(HANDBOOK, "Handbook.pdf", "updating")],
    });
    expect(await ask()).toMatchObject({
      reason: "verification_failed",
      message: `I found related passages but couldn't verify an answer against them. "Handbook.pdf" is still being updated, so it wasn't checked.`,
    });
  });
});

describe("someone else's document", () => {
  it.each([[[FOREIGN]], [[HANDBOOK, FOREIGN]]])("is not found: %j", async (documentIds) => {
    const { ask, embedder, hybridSearch, generate, stages } = setup();
    await expect(ask({ documentIds, history })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Document not found",
    });
    expect(embedder.embed).not.toHaveBeenCalled();
    expect(hybridSearch).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    // The response is still an ordinary 404: streaming starts with the first stage.
    expect(stages).toEqual([]);
  });
});

describe("a follow-up", () => {
  const question = "What about managers?";
  const standalone = "How much annual leave do managers get?";

  it("is searched as a standalone question", async () => {
    const { ask, embedder, hybridSearch, inputs } = setup();
    await ask({ question, history });
    expect(inputs.rewrite[0]).toContain("SECRET-HISTORY");
    expect(embedder.embed).toHaveBeenCalledWith([standalone]);
    expect(hybridSearch.mock.calls[0]?.[1].question).toBe(standalone);
  });

  it("is answered without the earlier answers", async () => {
    const { ask, inputs } = setup();
    await ask({ question, history });
    expect(inputs.answer[0]).toContain(question);
    expect(inputs.answer[0]).toContain(standalone);
    expect(inputs.answer[0]).not.toContain("SECRET-HISTORY");
  });

  it.each([
    ["unusable", null],
    ["empty", { question: "  " }],
    ["far too long", { question: "x".repeat(2001) }],
    ["carrying a number from an earlier answer", { question: "Do managers get 99 days?" }],
  ])("falls back to the question as asked when the rewrite is %s", async (_name, rewritten) => {
    const { ask, embedder, inputs } = setup({ rewritten });
    await ask({ question, history });
    expect(embedder.embed).toHaveBeenCalledWith([question]);
    expect(inputs.answer[0]).not.toContain("context spelled out");
  });

  it("keeps the numbers the user wrote", async () => {
    const rewritten = { question: "Do managers get 30 days of leave in 2026?" };
    const { ask, embedder } = setup({ rewritten });
    await ask({
      question: "Do managers get 30 days?",
      history: [{ question: "How much leave in 2026?", answer: "You get 99 days." }],
    });
    expect(embedder.embed).toHaveBeenCalledWith([rewritten.question]);
  });

  it("is not rewritten when there is no history", async () => {
    const { ask, inputs } = setup();
    await ask({ question });
    expect(inputs.rewrite).toEqual([]);
  });
});

describe("failures", () => {
  it("passes a provider failure on", async () => {
    const { ask, generate } = setup();
    generate.mockRejectedValue(new RetryableError("AI_UNAVAILABLE"));
    await expect(ask()).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });

  it("lets the caller stop every model call", async () => {
    const { ask, signals } = setup();
    const { signal } = new AbortController();
    await ask({ history }, signal);
    expect(signals).toEqual([signal, signal]);
  });
});

describe("logging", () => {
  it.each([
    ["an answer", {}, { status: "answered", hits: 1, attempts: 1, bestSimilarity: 0.8 }],
    [
      "a failed check",
      { answers: [bad, bad] },
      { status: "insufficient_evidence", reason: "verification_failed", attempts: 2 },
    ],
    [
      "nothing found",
      { hits: [] },
      { reason: "no_relevant_sources", hits: 0, attempts: 0, bestSimilarity: null },
    ],
  ])("records %s in numbers, never in words", async (_name, options, expected) => {
    const { ask, entries, logged } = setup(options);
    await ask({ history });
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ msg: "chat finished", userId: USER, ...expected });
    expect(logged()).not.toMatch(/SECRET|Handbook|annual|managers/);
  });
});
