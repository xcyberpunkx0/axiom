import {
  ChatRequest,
  GroundedAnswer,
  GroundedAnswerOutput,
  type AbstainReason,
  type ChatAnswer,
  type ChatStatusEvent,
  type UnavailableDocument,
} from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Env } from "../config/env";
import {
  createEmbedder,
  createGenerator,
  createOpenAI,
  type EmbeddingProvider,
  type GenerationProvider,
} from "../infrastructure/openai";
import { listDocuments } from "../repositories/document-repository";
import { hybridSearch, versionsStillActive } from "../repositories/search-repository";
import { getWorkspaceRevision } from "../repositories/workspace-repository";
import { AppError } from "../shared/errors";
import type { Logger } from "../shared/logger";
import { verifyAnswer, type Source, type Verification } from "./citation-validator";
import {
  ANSWER_INSTRUCTIONS,
  buildAnswerInput,
  buildRewriteInput,
  REWRITE_INSTRUCTIONS,
} from "./prompt-builder";

export interface ChatDeps {
  relevanceFloor: number;
  listDocuments: typeof listDocuments;
  getWorkspaceRevision: typeof getWorkspaceRevision;
  hybridSearch: typeof hybridSearch;
  versionsStillActive: typeof versionsStillActive;
  embedder: EmbeddingProvider;
  generator: GenerationProvider;
  logger: Logger;
}

export interface ChatArgs {
  /** From the verified token. */
  userId: string;
  /** Acts as that user, so RLS applies to everything read here. */
  db: SupabaseClient;
  request: ChatRequest;
  /** Aborted when nobody is waiting for the answer any more. */
  signal: AbortSignal;
}

export type AnswerQuestion = (
  args: ChatArgs,
  onStatus: (event: ChatStatusEvent) => void,
) => Promise<ChatAnswer>;

type Verified = Extract<Verification, { ok: true }>;
type Failure = "not_found" | "verification_failed" | "sources_changed";

const STATUS: Record<ChatStatusEvent["stage"], string> = {
  understanding: "Understanding your question",
  searching: "Searching your documents",
  generating: "Writing an answer",
  verifying: "Checking the answer against your documents",
};

const MAX_ATTEMPTS = 2;

const RewrittenQuestion = z.strictObject({ question: z.string() });

// ponytail: digits only. Facts carried over in words are left to REWRITE_INSTRUCTIONS.
const numbersIn = (text: string) => text.match(/\p{Nd}+/gu) ?? [];

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** '"A.pdf" is still being updated, so it wasn't checked.' Empty when every document is ready. */
function describeUnavailable(documents: UnavailableDocument[]): string {
  const isFailed = ({ status }: UnavailableDocument) =>
    status === "failed" || status === "update_failed";
  const sentence = (docs: UnavailableDocument[], one: string, many: string) =>
    docs.length === 0
      ? ""
      : `${list.format(docs.map(({ title }) => `"${title}"`))} ${docs.length === 1 ? `${one}, so it wasn't` : `${many}, so they weren't`} checked.`;
  return [
    sentence(
      documents.filter((document) => !isFailed(document)),
      "is still being updated",
      "are still being updated",
    ),
    sentence(documents.filter(isFailed), "couldn't be processed", "couldn't be processed"),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Why there is no answer, in words for the user. */
function explain(
  failure: Failure,
  unavailable: UnavailableDocument[],
): { reason: AbstainReason; message: string } {
  const notChecked = describeUnavailable(unavailable);
  switch (failure) {
    case "not_found":
      return notChecked === ""
        ? { reason: "no_relevant_sources", message: "I couldn't find that in your documents." }
        : {
            reason: "documents_unavailable",
            message: `I couldn't find that in the documents I could check. ${notChecked}`,
          };
    case "verification_failed":
      return {
        reason: "verification_failed",
        message:
          `I found related passages but couldn't verify an answer against them. ${notChecked}`.trim(),
      };
    case "sources_changed":
      return {
        reason: "sources_changed",
        message: "Your documents changed while I was answering. Please ask again.",
      };
  }
}

/** Answers only what the user's documents support, and otherwise says why it cannot. */
export function createChat(deps: ChatDeps): AnswerQuestion {
  const { generator, embedder, logger } = deps;

  /** A follow-up, rewritten so that it can be searched without the conversation. */
  async function standaloneQuestion({ request, signal }: ChatArgs): Promise<string> {
    if (request.history.length === 0) return request.question;
    const rewritten = await generator.generate({
      purpose: "rewrite",
      instructions: REWRITE_INSTRUCTIONS,
      input: buildRewriteInput(request.question, request.history),
      schema: RewrittenQuestion,
      signal,
    });
    const question = ChatRequest.shape.question.safeParse(rewritten?.question);
    if (!question.success) return request.question;
    // The rewrite reaches the answering model, so it must not carry what an earlier answer said.
    const asked = new Set(
      [request, ...request.history].flatMap((turn) => numbersIn(turn.question)),
    );
    return numbersIn(question.data).every((n) => asked.has(n)) ? question.data : request.question;
  }

  /** One attempt: a verified answer, what was wrong with it, or the model's own abstention. */
  async function attempt(
    input: string,
    sources: Source[],
    signal: AbortSignal,
    onVerifying: () => void,
  ): Promise<Verification | "not_found"> {
    const output = await generator.generate({
      purpose: "answer",
      instructions: ANSWER_INSTRUCTIONS,
      input,
      schema: GroundedAnswerOutput,
      signal,
    });
    if (output === null) return { ok: false, reason: "It was incomplete or unreadable." };
    onVerifying();
    const answer = GroundedAnswer.safeParse(output);
    if (!answer.success) return { ok: false, reason: "It broke the rules on claims and evidence." };
    if (answer.data.status === "insufficient_evidence") return "not_found";
    return verifyAnswer(answer.data, sources);
  }

  async function findAnswer(
    args: ChatArgs,
    report: (stage: ChatStatusEvent["stage"]) => void,
    trace: { hits: number; attempts: number; bestSimilarity: number | null },
  ): Promise<Verified | Failure> {
    const { db, request, signal } = args;

    report("understanding");
    const question = await standaloneQuestion(args);

    report("searching");
    const [embedding] = await embedder.embed([question]);
    if (!embedding) throw new Error("the question has no embedding");
    const hits = await deps.hybridSearch(db, {
      question,
      embedding,
      documentIds: request.documentIds,
    });

    const similarities = hits.flatMap(({ similarity }) => similarity ?? []);
    trace.hits = hits.length;
    trace.bestSimilarity = similarities.length > 0 ? Math.max(...similarities) : null;
    const isRelevant =
      hits.some(({ keywordScore }) => keywordScore !== null) ||
      (trace.bestSimilarity !== null && trace.bestSimilarity >= deps.relevanceFloor);
    if (!isRelevant) return "not_found";

    const sources = hits.map(({ source }, i) => ({ ...source, id: `S${i + 1}` }));
    let retryReason: string | undefined;
    while (trace.attempts < MAX_ATTEMPTS) {
      trace.attempts++;
      report("generating");
      const input = buildAnswerInput({
        question: request.question,
        standaloneQuestion: question === request.question ? undefined : question,
        sources,
        retryReason,
      });
      const result = await attempt(input, sources, signal, () => report("verifying"));
      if (result === "not_found") return result;
      if (result.ok) {
        const versionIds = [...new Set(result.citations.map(({ versionId }) => versionId))];
        return (await deps.versionsStillActive(db, versionIds)) ? result : "sources_changed";
      }
      retryReason = result.reason;
    }
    return "verification_failed";
  }

  return async (args, onStatus) => {
    const { db, userId, request } = args;
    // Before the search: a change made after this must raise the revision the user is told.
    const [documents, workspaceRevision] = await Promise.all([
      deps.listDocuments(db, userId),
      deps.getWorkspaceRevision(db, userId),
    ]);
    const { documentIds } = request;
    // The list holds only the user's own, so someone else's document is simply not there.
    if (documentIds?.some((id) => !documents.some((document) => document.id === id))) {
      throw AppError.notFound("Document not found");
    }
    const unavailable = documents.flatMap(({ id, title, status }) =>
      status === "ready" || (documentIds && !documentIds.includes(id))
        ? []
        : [{ id, title, status }],
    );

    const trace = { hits: 0, attempts: 0, bestSimilarity: null };
    const report = (stage: ChatStatusEvent["stage"]) => onStatus({ stage, message: STATUS[stage] });
    const found = await findAnswer(args, report, trace);
    const answer: ChatAnswer =
      typeof found === "string"
        ? {
            status: "insufficient_evidence",
            ...explain(found, unavailable),
            workspaceRevision,
          }
        : {
            status: "answered",
            claims: found.claims,
            citations: found.citations,
            workspaceRevision,
            ...(unavailable.length > 0 && { unavailableDocuments: unavailable }),
          };

    const reason = answer.status === "answered" ? undefined : answer.reason;
    logger.info({ userId, status: answer.status, reason, ...trace }, "chat finished");
    return answer;
  };
}

export function chatDeps(env: Env, logger: Logger): ChatDeps {
  const openai = createOpenAI(env.OPENAI_API_KEY);
  return {
    relevanceFloor: env.RELEVANCE_FLOOR,
    listDocuments,
    getWorkspaceRevision,
    hybridSearch,
    versionsStillActive,
    embedder: createEmbedder(openai, env.EMBEDDING_MODEL, logger),
    generator: createGenerator(openai, env.GENERATION_MODEL, logger),
    logger,
  };
}
