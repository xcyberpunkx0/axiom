import { describe, expect, it } from "vitest";
import { readSse } from "./sse";

function stream(...chunks: (string | Uint8Array)[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? encoder.encode(c) : c);
      controller.close();
    },
  });
}

async function all(body: ReadableStream<Uint8Array>) {
  const events = [];
  for await (const e of readSse(body)) events.push(e);
  return events;
}

describe("readSse", () => {
  it("reads two events from one chunk", async () => {
    expect(
      await all(stream('event: status\ndata: {"a":1}\n\nevent: answer\ndata: {}\n\n')),
    ).toEqual([
      { event: "status", data: '{"a":1}' },
      { event: "answer", data: "{}" },
    ]);
  });

  it("reads one event spread over several chunks", async () => {
    expect(await all(stream("eve", "nt: answer\nda", 'ta: {"b"', ":2}\n", "\n"))).toEqual([
      { event: "answer", data: '{"b":2}' },
    ]);
  });

  it("keeps a character split between chunks", async () => {
    const bytes = new TextEncoder().encode('event: answer\ndata: "café"\n\n');
    const cut = bytes.indexOf(0xc3) + 1; // inside the two bytes of "é"
    expect(await all(stream(bytes.slice(0, cut), bytes.slice(cut)))).toEqual([
      { event: "answer", data: '"café"' },
    ]);
  });

  it("drops an event the stream ended in the middle of", async () => {
    expect(await all(stream("event: answer\ndata: {"))).toEqual([]);
  });
});
