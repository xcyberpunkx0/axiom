import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { IngestionError, RetryableError } from "../shared/errors";
import type { Logger } from "../shared/logger";
import type { TranscribePage, Transcript } from "./document-parser";

// queue.test.ts checks that a job's time limit covers these.
export const VISION_TIMEOUT_MS = 120_000;
export const MAX_RETRIES = 2;
/** Timeout, conflict, rate limit. */
const TRANSIENT_4XX = new Set([408, 409, 429]);

const KEY_CHECK_TIMEOUT_MS = 10_000;
const EMBEDDING_TIMEOUT_MS = 60_000;
const GENERATION_TIMEOUT_MS = 60_000;
/** Includes reasoning. Reaching this counts as no answer. */
const MAX_GENERATION_TOKENS = 8000;
export const EMBEDDING_DIMENSIONS = 1536;
/** Stays under the API's 300,000 tokens per request even if every input is of the maximum length. */
const EMBEDDING_BATCH = 32;

/** A full page needs a few thousand tokens. Reaching this fails the page. */
const MAX_TRANSCRIPT_TOKENS = 16_000;

const TRANSCRIBE_PROMPT = `Transcribe to Markdown. Tables as Markdown tables. Add nothing.

Set status to:
- "content" when the page has text, tables or figures. Put the transcription in markdown.
- "blank" when the page is empty, including when no page content reached you. Leave markdown empty.
- "unreadable" when any number, or much of the text, is too unclear to read with certainty, for example on a blurred scan. Leave markdown empty. Never guess.`;

// Structured, so that a remark about the page can never be indexed as its text.
const TranscriptSchema = z.object({
  status: z.enum(["content", "blank", "unreadable"]),
  markdown: z.string(),
});

const EmbeddingData = z.array(
  z.object({
    index: z.number(),
    embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS),
  }),
);

export function createOpenAI(
  apiKey: string,
  options: { fetch?: typeof fetch; maxRetries?: number } = {},
): OpenAI {
  return new OpenAI({
    apiKey,
    maxRetries: MAX_RETRIES,
    // The SDK's own debug log would print request and response bodies.
    logLevel: "off",
    ...options,
  });
}

/** False only when OpenAI refuses the key. An outage says nothing about the key. */
export async function isKeyAccepted(client: OpenAI, logger: Logger): Promise<boolean> {
  try {
    await client.models.list({ timeout: KEY_CHECK_TIMEOUT_MS });
    return true;
  } catch (err) {
    // Never the message: OpenAI's quotes part of the key.
    const status = err instanceof OpenAI.APIError ? err.status : undefined;
    if (status === 401) return false;
    logger.warn({ status }, "could not check the OpenAI key");
    return true;
  }
}

/**
 * Replaces the SDK's errors, whose messages may quote the request, with ours.
 * Bad requests fail the document; anything that may pass with time is retryable.
 */
async function callProvider<T>(logger: Logger, model: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    // The caller's own doing, so nothing failed.
    if (err instanceof OpenAI.APIUserAbortError) throw err;
    const { status, code, requestID } =
      err instanceof OpenAI.APIError ? err : { status: undefined, code: undefined, requestID: "" };
    logger.warn({ model, status, code, requestID }, "provider call failed");
    const rejected =
      status !== undefined && status >= 400 && status < 500 && !TRANSIENT_4XX.has(status);
    throw rejected
      ? new IngestionError("AI_REQUEST_REJECTED")
      : new RetryableError("AI_UNAVAILABLE");
  }
}

/** A truncated or refused page is an error: part of a page must never pass for all of it. */
export function createTranscriber(client: OpenAI, model: string, logger: Logger): TranscribePage {
  return async (pagePdf) => {
    const startedAt = performance.now();
    const response = await callProvider(logger, model, () =>
      client.responses.create(
        {
          model,
          store: false,
          max_output_tokens: MAX_TRANSCRIPT_TOKENS,
          // Kept apart from the page, which is untrusted.
          instructions: TRANSCRIBE_PROMPT,
          text: { format: zodTextFormat(TranscriptSchema, "transcript") },
          input: [
            {
              role: "user",
              content: [
                {
                  type: "input_file",
                  filename: "page.pdf",
                  file_data: `data:application/pdf;base64,${Buffer.from(pagePdf).toString("base64")}`,
                },
              ],
            },
          ],
        },
        { timeout: VISION_TIMEOUT_MS },
      ),
    );

    // Before the checks below: a failed call is billed too. Counts only, never content.
    logger.info(
      {
        model,
        durationMs: Math.round(performance.now() - startedAt),
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
        reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens,
      },
      "vision call",
    );
    return readTranscript(response);
  };
}

function readTranscript(response: OpenAI.Responses.Response): Transcript {
  const { status, incomplete_details } = response;
  if (status === "incomplete") {
    throw new IngestionError(
      incomplete_details?.reason === "max_output_tokens" ? "VISION_TRUNCATED" : "VISION_REFUSED",
    );
  }
  // The provider failed, not the page, so a retry can help.
  if (status !== "completed") {
    throw new RetryableError("AI_UNAVAILABLE", `vision call ended as ${status}`);
  }

  const refused = response.output.some(
    (item) => item.type === "message" && item.content.some((content) => content.type === "refusal"),
  );
  if (refused) throw new IngestionError("VISION_REFUSED");
  try {
    return TranscriptSchema.parse(JSON.parse(response.output_text));
  } catch {
    // The original error is dropped on purpose: JSON.parse quotes the text it rejects.
    throw new RetryableError("AI_UNAVAILABLE", "vision call returned an invalid transcript");
  }
}

export interface EmbeddingProvider {
  /** One vector per text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

export function createEmbedder(client: OpenAI, model: string, logger: Logger): EmbeddingProvider {
  async function embedBatch(input: string[]): Promise<number[][]> {
    const startedAt = performance.now();
    const response = await callProvider(logger, model, () =>
      client.embeddings.create(
        { model, input, encoding_format: "float" },
        { timeout: EMBEDDING_TIMEOUT_MS },
      ),
    );
    logger.info(
      {
        model,
        durationMs: Math.round(performance.now() - startedAt),
        inputs: input.length,
        inputTokens: response.usage?.prompt_tokens,
      },
      "embedding call",
    );
    const result = EmbeddingData.safeParse(response.data);
    // A vector on the wrong chunk would cite the wrong page.
    if (
      !result.success ||
      result.data.length !== input.length ||
      result.data.some(({ index }, position) => index !== position)
    ) {
      throw new RetryableError("AI_UNAVAILABLE", "embedding call returned invalid vectors");
    }
    return result.data.map(({ embedding }) => embedding);
  }

  return {
    async embed(texts) {
      const embeddings: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBEDDING_BATCH) {
        embeddings.push(...(await embedBatch(texts.slice(i, i + EMBEDDING_BATCH))));
      }
      return embeddings;
    },
  };
}

export interface GenerationProvider {
  /** Null when the model refused, was cut short or returned something unreadable. */
  generate<T>(args: {
    purpose: "rewrite" | "answer";
    instructions: string;
    /** Holds untrusted text, so it is kept apart from the instructions. */
    input: string;
    schema: z.ZodType<T>;
    signal?: AbortSignal;
  }): Promise<T | null>;
}

export function createGenerator(client: OpenAI, model: string, logger: Logger): GenerationProvider {
  return {
    async generate({ purpose, instructions, input, schema, signal }) {
      const startedAt = performance.now();
      const response = await callProvider(logger, model, () =>
        client.responses.create(
          {
            model,
            store: false,
            max_output_tokens: MAX_GENERATION_TOKENS,
            instructions,
            text: { format: zodTextFormat(schema, purpose) },
            input,
          },
          { timeout: GENERATION_TIMEOUT_MS, signal },
        ),
      );

      // Before the checks below: a failed call is billed too. Counts only, never content.
      logger.info(
        {
          model,
          purpose,
          durationMs: Math.round(performance.now() - startedAt),
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
          reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens,
        },
        "generation call",
      );

      if (response.status === "incomplete") return null;
      if (response.status !== "completed") {
        throw new RetryableError("AI_UNAVAILABLE", `generation call ended as ${response.status}`);
      }
      try {
        // A refusal has no output text, so it fails to parse too.
        return schema.parse(JSON.parse(response.output_text));
      } catch {
        return null;
      }
    },
  };
}
