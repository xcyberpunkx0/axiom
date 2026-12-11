import { GroundedAnswerOutput } from "@axiom/contracts";
import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "../testing";
import {
  createEmbedder,
  createGenerator,
  createOpenAI,
  createTranscriber,
  EMBEDDING_DIMENSIONS,
  isKeyAccepted,
  MAX_RETRIES,
} from "./openai";

const PAGE = new TextEncoder().encode("%PDF-page");
const usage = {
  input_tokens: 3030,
  output_tokens: 107,
  output_tokens_details: { reasoning_tokens: 18 },
};

const message = (content: object) => ({
  object: "response",
  status: "completed",
  usage,
  output: [{ type: "message", role: "assistant", content: [content] }],
});
const answer = (text: string) => message({ type: "output_text", text, annotations: [] });

/** A transcriber whose provider always gives this response. */
function setup(response: object, httpStatus = 200) {
  const bodies: unknown[] = [];
  const client = createOpenAI("test-key", {
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      // Lets the SDK retry without waiting.
      const headers = { "content-type": "application/json", "retry-after-ms": "1" };
      return new Response(JSON.stringify(response), { status: httpStatus, headers });
    },
  });
  const log = createCaptureLogger();
  return { bodies, log, transcribe: createTranscriber(client, "test-vision-model", log.logger) };
}

describe("isKeyAccepted", () => {
  const check = async (fetch: typeof globalThis.fetch) => {
    const log = createCaptureLogger();
    const client = createOpenAI("sk-test-key", { fetch, maxRetries: 0 });
    return { accepted: await isKeyAccepted(client, log.logger), logged: log.text() };
  };
  const error = { error: { message: "Incorrect API key provided: sk-test-key" } };

  it.each([
    [200, true],
    [401, false],
    // Not proof of a bad key: a restricted key, a rate limit, an outage.
    [403, true],
    [429, true],
    [500, true],
  ])("on status %i gives %s", async (status, accepted) => {
    const result = await check(async () => Response.json({ data: [], ...error }, { status }));
    expect(result.accepted).toBe(accepted);
    expect(result.logged).not.toContain("sk-test-key");
  });

  it("does not blame the key when OpenAI cannot be reached", async () => {
    const result = await check(async () => {
      throw new TypeError("fetch failed");
    });
    expect(result.accepted).toBe(true);
    expect(result.logged).toContain("could not check the OpenAI key");
  });

  it("asks OpenAI for its model list, with the key", async () => {
    const calls: [string, string | null][] = [];
    await check(async (url, init) => {
      calls.push([String(url), new Headers(init?.headers).get("authorization")]);
      return Response.json({ data: [] });
    });
    expect(calls).toEqual([["https://api.openai.com/v1/models", "Bearer sk-test-key"]]);
  });
});

describe("createTranscriber", () => {
  it.each([
    { status: "content", markdown: "| Hotel | 140 EUR |" },
    { status: "blank", markdown: "" },
    { status: "unreadable", markdown: "" },
  ])("returns a $status page", async (transcript) => {
    const { transcribe } = setup(answer(JSON.stringify(transcript)));
    await expect(transcribe(PAGE)).resolves.toEqual(transcript);
  });

  it("sends the page as a file, and asks for a strict, unstored, structured answer", async () => {
    const { transcribe, bodies } = setup(answer('{"status":"blank","markdown":""}'));
    await transcribe(PAGE);

    const file_data = `data:application/pdf;base64,${Buffer.from(PAGE).toString("base64")}`;
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      model: "test-vision-model",
      store: false,
      instructions: expect.stringContaining("Add nothing."),
      input: [{ role: "user", content: [{ type: "input_file", file_data }] }],
      text: {
        format: {
          type: "json_schema",
          strict: true,
          schema: {
            properties: { status: { enum: ["content", "blank", "unreadable"] } },
            required: ["status", "markdown"],
            additionalProperties: false,
          },
        },
      },
    });
    expect(bodies[0]).not.toHaveProperty("tools");
  });

  it.each([
    ["prose instead of JSON", "SECRET CONTENT"],
    ["an unknown status", '{"status":"SECRET CONTENT","markdown":""}'],
    ["a missing field", '{"status":"content","note":"SECRET CONTENT"}'],
  ])("rejects %s without quoting it", async (_name, text) => {
    const { transcribe } = setup(answer(text));
    const error: unknown = await transcribe(PAGE).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    const { stack, cause } = error as Error;
    expect(stack).toContain("invalid transcript");
    expect(stack).not.toContain("SECRET");
    expect(cause).toBeUndefined();
  });

  it.each([
    ["max_output_tokens", "VISION_TRUNCATED"],
    ["content_filter", "VISION_REFUSED"],
  ])("fails a page cut short by %s", async (reason, code) => {
    const { transcribe } = setup({
      ...answer('{"status":"content","markdown":"half"}'),
      status: "incomplete",
      incomplete_details: { reason },
    });
    await expect(transcribe(PAGE)).rejects.toMatchObject({ code });
  });

  it("fails a refused page", async () => {
    const { transcribe } = setup(message({ type: "refusal", refusal: "I can't help with that." }));
    await expect(transcribe(PAGE)).rejects.toMatchObject({ code: "VISION_REFUSED" });
  });

  it("fails retryably when the provider fails", async () => {
    const { transcribe } = setup({
      ...answer('{"status":"blank","markdown":""}'),
      status: "failed",
    });
    await expect(transcribe(PAGE)).rejects.toMatchObject({
      name: "RetryableError",
      code: "AI_UNAVAILABLE",
    });
  });

  it.each([
    ["succeeds", '{"status":"content","markdown":"SECRET CONTENT"}'],
    ["fails", "SECRET CONTENT"],
  ])("logs token counts, never content, when the page %s", async (_name, text) => {
    const { transcribe, log } = setup(answer(text));
    await transcribe(PAGE).catch(() => undefined);
    expect(log.entries()).toEqual([
      expect.objectContaining({
        msg: "vision call",
        model: "test-vision-model",
        inputTokens: 3030,
        outputTokens: 107,
        reasoningTokens: 18,
      }),
    ]);
    expect(log.text()).not.toContain("SECRET");
  });

  it("retries a busy provider a limited number of times", async () => {
    const { transcribe, bodies } = setup({ error: { message: "busy" } }, 429);
    await expect(transcribe(PAGE)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
    expect(bodies).toHaveLength(1 + MAX_RETRIES);
  });

  it.each([
    [400, "IngestionError", "AI_REQUEST_REJECTED"],
    [401, "IngestionError", "AI_REQUEST_REJECTED"],
    [408, "RetryableError", "AI_UNAVAILABLE"],
    [500, "RetryableError", "AI_UNAVAILABLE"],
  ])("turns HTTP %i into %s without quoting the provider", async (status, name, code) => {
    const { transcribe, log } = setup({ error: { message: "SECRET CONTENT" } }, status);
    const error: unknown = await transcribe(PAGE).catch((err: unknown) => err);
    expect(error).toMatchObject({ name, code });
    expect((error as Error).stack).not.toContain("SECRET");
    expect((error as Error).cause).toBeUndefined();
    expect(log.entries()).toEqual([
      expect.objectContaining({ msg: "provider call failed", status }),
    ]);
    expect(log.text()).not.toContain("SECRET");
  });

  it("treats a broken connection as retryable", async () => {
    const client = createOpenAI("test-key", {
      fetch: () => Promise.reject(new Error("SECRET CONTENT")),
      maxRetries: 0,
    });
    const transcribe = createTranscriber(client, "m", createCaptureLogger().logger);
    await expect(transcribe(PAGE)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });
});

describe("createEmbedder", () => {
  type Vector = { index: number; embedding: number[] };

  /** The first number of each vector is the number at the end of its text. */
  function setupEmbedder(change: (vectors: Vector[]) => Vector[] = (vectors) => vectors) {
    const inputs: string[][] = [];
    const client = createOpenAI("test-key", {
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { input: string[]; model: string };
        expect(body).toMatchObject({ model: "test-embedding-model", encoding_format: "float" });
        inputs.push(body.input);
        const vectors = body.input.map((text, index) => ({
          index,
          embedding: [Number(text.split(" ").at(-1)), ...Array(EMBEDDING_DIMENSIONS - 1).fill(0)],
        }));
        return Response.json({ data: change(vectors), usage: { prompt_tokens: 7 } });
      },
    });
    const log = createCaptureLogger();
    return { inputs, log, embedder: createEmbedder(client, "test-embedding-model", log.logger) };
  }
  const texts = Array.from({ length: 70 }, (_, i) => `SECRET ${i}`);

  it("embeds in batches and keeps the order", async () => {
    const { embedder, inputs, log } = setupEmbedder();
    const vectors = await embedder.embed(texts);
    expect(inputs.map((input) => input.length)).toEqual([32, 32, 6]);
    expect(vectors.map((vector) => vector[0])).toEqual(texts.map((_, i) => i));
    expect(log.entries()[0]).toMatchObject({ msg: "embedding call", inputs: 32, inputTokens: 7 });
    expect(log.text()).not.toContain("SECRET");
  });

  it.each<[string, (vectors: Vector[]) => Vector[]]>([
    ["one vector too few", (vectors) => vectors.slice(1)],
    ["vectors out of order", (vectors) => vectors.toReversed()],
    ["short vectors", (vectors) => vectors.map((v) => ({ ...v, embedding: v.embedding.slice(1) }))],
  ])("rejects %s", async (_name, change) => {
    const { embedder } = setupEmbedder(change);
    await expect(embedder.embed(texts)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });
});

describe("createGenerator", () => {
  const grounded = {
    status: "answered",
    claims: [{ text: "SECRET CLAIM", evidence: [{ sourceId: "S1", quote: "SECRET QUOTE" }] }],
  };
  const args = {
    purpose: "answer" as const,
    instructions: "Answer from the sources.",
    input: "SECRET INPUT",
    schema: GroundedAnswerOutput,
  };

  function setupGenerator(response: object, httpStatus = 200) {
    const bodies: unknown[] = [];
    const client = createOpenAI("test-key", {
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json(response, {
          status: httpStatus,
          headers: { "retry-after-ms": "1" },
        });
      },
    });
    const log = createCaptureLogger();
    return { bodies, log, generator: createGenerator(client, "test-model", log.logger) };
  }

  const logged = expect.objectContaining({
    msg: "generation call",
    purpose: "answer",
    model: "test-model",
    durationMs: expect.any(Number),
    inputTokens: 3030,
    outputTokens: 107,
    reasoningTokens: 18,
  });

  it("asks for a strict, unstored answer, without tools", async () => {
    const { generator, bodies } = setupGenerator(answer(JSON.stringify(grounded)));
    await expect(generator.generate(args)).resolves.toEqual(grounded);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      model: "test-model",
      store: false,
      max_output_tokens: 8000,
      instructions: "Answer from the sources.",
      input: "SECRET INPUT",
      text: {
        format: {
          type: "json_schema",
          strict: true,
          schema: { required: ["status", "claims"], additionalProperties: false },
        },
      },
    });
    expect(bodies[0]).not.toHaveProperty("tools");
  });

  it("logs token counts, never content", async () => {
    const { generator, log } = setupGenerator(answer(JSON.stringify(grounded)));
    await generator.generate(args);
    expect(log.entries()).toEqual([logged]);
    expect(log.text()).not.toContain("SECRET");
  });

  it.each([
    ["a refusal", message({ type: "refusal", refusal: "SECRET REFUSAL" })],
    [
      "an answer cut short",
      {
        ...answer(JSON.stringify(grounded)),
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      },
    ],
    ["prose instead of JSON", answer("SECRET PROSE")],
    ["JSON of another shape", answer('{"status":"SECRET"}')],
  ])("gives null for %s, and still logs its tokens", async (_name, response) => {
    const { generator, log } = setupGenerator(response);
    await expect(generator.generate(args)).resolves.toBeNull();
    expect(log.entries()).toEqual([logged]);
    expect(log.text()).not.toContain("SECRET");
  });

  it("fails retryably when the provider does", async () => {
    const { generator, log } = setupGenerator({ error: { message: "SECRET" } }, 500);
    const error: unknown = await generator.generate(args).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "RetryableError", code: "AI_UNAVAILABLE" });
    expect((error as Error).stack).not.toContain("SECRET");
    expect(log.text()).not.toContain("SECRET");

    const failed = setupGenerator({ ...answer(""), status: "failed" });
    await expect(failed.generator.generate(args)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });

  it("stops the request when the caller gives up, without calling that a failure", async () => {
    const controller = new AbortController();
    let aborted = false;
    const client = createOpenAI("test-key", {
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
          controller.abort();
        }),
    });
    const log = createCaptureLogger();
    const generator = createGenerator(client, "test-model", log.logger);
    await expect(generator.generate({ ...args, signal: controller.signal })).rejects.toBeInstanceOf(
      Error,
    );
    expect(aborted).toBe(true);
    expect(log.entries()).toEqual([]);
  });
});
