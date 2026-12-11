import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { IngestionError } from "../shared/errors";
import type { Logger } from "../shared/logger";
import type { TranscribePage, Transcript } from "./document-parser";

// queue.test.ts checks that a job's time limit covers these.
export const VISION_TIMEOUT_MS = 120_000;
export const MAX_RETRIES = 2;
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

export function createOpenAI(apiKey: string, options: { fetch?: typeof fetch } = {}): OpenAI {
  return new OpenAI({
    apiKey,
    maxRetries: MAX_RETRIES,
    // The SDK's own debug log would print request and response bodies.
    logLevel: "off",
    ...options,
  });
}

/** A truncated or refused page is an error: part of a page must never pass for all of it. */
export function createTranscriber(client: OpenAI, model: string, logger: Logger): TranscribePage {
  return async (pagePdf) => {
    const startedAt = performance.now();
    const response = await client.responses.create(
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
  if (status !== "completed") throw new Error(`vision call ended as ${status}`);

  const refused = response.output.some(
    (item) => item.type === "message" && item.content.some((content) => content.type === "refusal"),
  );
  if (refused) throw new IngestionError("VISION_REFUSED");
  try {
    return TranscriptSchema.parse(JSON.parse(response.output_text));
  } catch {
    // The original error is dropped on purpose: JSON.parse quotes the text it rejects.
    throw new Error("vision call returned an invalid transcript");
  }
}
