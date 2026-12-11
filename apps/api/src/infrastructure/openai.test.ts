import { describe, expect, it } from "vitest";
import { createCaptureLogger } from "../testing";
import { createOpenAI, createTranscriber, MAX_RETRIES } from "./openai";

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
    const error: unknown = await transcribe(PAGE).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty("code");
    expect((error as Error).message).toContain("failed");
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
    await expect(transcribe(PAGE)).rejects.toMatchObject({ status: 429 });
    expect(bodies).toHaveLength(1 + MAX_RETRIES);
  });
});
