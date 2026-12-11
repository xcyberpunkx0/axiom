import { ErrorEnvelope, HealthResponse } from "@axiom/contracts";
import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import { loadEnv } from "./config/env";
import { errorHandler } from "./middleware/error-handler";
import { genReqId } from "./middleware/request-id";
import { serializers } from "./shared/logger";
import { createCaptureLogger, noChat, noDocuments, validEnvSource } from "./testing";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function setup() {
  const capture = createCaptureLogger();
  const app = createApp({
    env: loadEnv(validEnvSource),
    logger: capture.logger,
    documents: noDocuments,
    answerQuestion: noChat,
  });
  return { app, ...capture };
}

function expectEnvelope(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const body = ErrorEnvelope.parse(res.body);
  expect(body.error.code).toBe(code);
  expect(body.error.requestId).toBe(res.headers["x-request-id"]);
  return body;
}

describe("GET /health", () => {
  it("matches the HealthResponse contract", async () => {
    const res = await request(setup().app).get("/health");
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(res.body)).toEqual({ status: "ok" });
  });

  it("sets security headers and hides the framework", async () => {
    const res = await request(setup().app).get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("request id", () => {
  it("reuses a well-formed incoming X-Request-Id", async () => {
    const res = await request(setup().app).get("/health").set("X-Request-Id", "trace_abc-123");
    expect(res.headers["x-request-id"]).toBe("trace_abc-123");
  });

  it.each([
    ["malformed", "bad id: <script>"],
    ["too long", "a".repeat(129)],
  ])("replaces a %s X-Request-Id with a UUID", async (_name, incoming) => {
    const res = await request(setup().app).get("/health").set("X-Request-Id", incoming);
    expect(res.headers["x-request-id"]).toMatch(UUID);
  });

  it("generates a UUID when none is sent", async () => {
    const res = await request(setup().app).get("/health");
    expect(res.headers["x-request-id"]).toMatch(UUID);
  });
});

describe("error envelopes", () => {
  it("returns 404 NOT_FOUND for unknown routes", async () => {
    const res = await request(setup().app).get("/api/v1/nope");
    expectEnvelope(res, 404, "NOT_FOUND");
  });

  it("returns 400 BAD_REQUEST for malformed JSON", async () => {
    const res = await request(setup().app)
      .post("/api/v1/chat")
      .set("Content-Type", "application/json")
      .send('{"question": ');
    expectEnvelope(res, 400, "BAD_REQUEST");
  });

  it("returns 413 PAYLOAD_TOO_LARGE above 64kb", async () => {
    const res = await request(setup().app)
      .post("/api/v1/chat")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ question: "x".repeat(70 * 1024) }));
    expectEnvelope(res, 413, "PAYLOAD_TOO_LARGE");
  });

  it("returns a generic 500 INTERNAL for unknown errors and logs only safe fields", async () => {
    const { logger, text, entries } = createCaptureLogger();
    const app = express();
    app.use(pinoHttp({ logger, genReqId, serializers }));
    app.get("/boom", () => {
      throw Object.assign(new Error("db exploded"), { body: "RAW-BODY-SECRET", code: "E_DB" });
    });
    app.use(errorHandler);

    const res = await request(app).get("/boom");
    const body = expectEnvelope(res, 500, "INTERNAL");
    expect(body.error.message).not.toContain("db exploded");

    const logged = entries().find((e) => e.msg === "unhandled error");
    expect(Object.keys(logged?.err ?? {}).toSorted()).toEqual(["code", "message", "name", "stack"]);
    expect(text()).not.toContain("RAW-BODY-SECRET");
  });
});

describe("CORS", () => {
  it("allows the configured web origin", async () => {
    const res = await request(setup().app).get("/health").set("Origin", "http://localhost:3000");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });

  it("gives other origins no allow header", async () => {
    const res = await request(setup().app).get("/health").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("logging", () => {
  it("never logs request bodies, query strings, cookies or bearer tokens", async () => {
    const { app, text, entries } = setup();

    const malformed = await request(app)
      .post("/api/v1/chat?access_token=QUERY-SECRET")
      .set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.BEARER-SECRET.sig")
      .set("Cookie", "sb-session=COOKIE-SECRET")
      .set("Content-Type", "application/json")
      .send('{"question": "BODY-SECRET what is my salary", ');
    expect(malformed.status).toBe(400);

    const oversized = await request(app)
      .post("/api/v1/chat")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ question: `LARGE-BODY-SECRET ${"x".repeat(70 * 1024)}` }));
    expect(oversized.status).toBe(413);

    const output = text();
    expect(output).toContain(malformed.headers["x-request-id"]);
    for (const secret of [
      "BODY-SECRET",
      "salary",
      "QUERY-SECRET",
      "BEARER-SECRET",
      "COOKIE-SECRET",
    ]) {
      expect(output).not.toContain(secret);
    }

    const completed = entries().find((e) => e.msg === "request completed");
    expect(completed?.req).toEqual({
      id: malformed.headers["x-request-id"],
      method: "POST",
      path: "/api/v1/chat",
    });
  });
});
