import { expect, it } from "vitest";
import { MAX_CONCURRENT_VISION_CALLS, MAX_VISION_PAGES } from "./document-parser";
import { MAX_RETRIES, VISION_TIMEOUT_MS } from "./openai";
import { QUEUE_OPTIONS, QUEUES } from "./queue";

it("gives an ingestion job time for the slowest honest vision run", () => {
  const CONCURRENT_JOBS = 2;
  const MAX_RETRY_WAIT_MS = 60_000; // The longest Retry-After the OpenAI client obeys.
  const slowestPage = (1 + MAX_RETRIES) * VISION_TIMEOUT_MS + MAX_RETRIES * MAX_RETRY_WAIT_MS;
  const rounds = (CONCURRENT_JOBS * MAX_VISION_PAGES) / MAX_CONCURRENT_VISION_CALLS;

  const limit = QUEUE_OPTIONS[QUEUES.ingestVersion].expireInSeconds * 1000;
  expect(limit).toBeGreaterThanOrEqual(rounds * slowestPage);
});
