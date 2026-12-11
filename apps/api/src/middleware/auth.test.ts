import { ErrorEnvelope } from "@axiom/contracts";
import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import { createSupabaseTokenVerifier, type TokenVerifier } from "../infrastructure/supabase";
import { AppError } from "../shared/errors";
import { serializers } from "../shared/logger";
import { createCaptureLogger, noChat, noDocuments, validEnvSource } from "../testing";
import { errorHandler } from "./error-handler";
import { getAuth, requireAuth } from "./auth";
import { createChatRateLimit, createUploadRateLimit } from "./rate-limit";
import { genReqId } from "./request-id";

const USER_A = "00000000-0000-4000-8000-00000000000a";
const USER_B = "00000000-0000-4000-8000-00000000000b";

const TOKENS: Record<string, string> = { "token-a": USER_A, "token-b": USER_B };
const fakeVerify: TokenVerifier = async (token) => TOKENS[token] ?? null;

function expectEnvelope(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(ErrorEnvelope.parse(res.body).error.code).toBe(code);
}

describe("requireAuth on GET /api/v1/workspace/revision", () => {
  const setup = (verifyToken: TokenVerifier = fakeVerify) => {
    const capture = createCaptureLogger();
    const app = createApp({
      env: loadEnv(validEnvSource),
      logger: capture.logger,
      documents: noDocuments,
      answerQuestion: noChat,
      verifyToken,
    });
    return { app, ...capture };
  };
  const revision = (app: express.Express) => request(app).get("/api/v1/workspace/revision");

  it("returns the 401 envelope without an Authorization header", async () => {
    expectEnvelope(await revision(setup().app), 401, "UNAUTHENTICATED");
  });

  it.each([
    ["a non-Bearer scheme", "Basic dXNlcjpwYXNz"],
    ["an empty Bearer token", "Bearer "],
    ["a token with spaces", "Bearer a b"],
  ])("returns 401 for %s without calling the verifier", async (_name, header) => {
    let called = false;
    const { app } = setup(async () => {
      called = true;
      return USER_A;
    });
    expectEnvelope(await revision(app).set("Authorization", header), 401, "UNAUTHENTICATED");
    expect(called).toBe(false);
  });

  it("returns 401 when the verifier rejects the token", async () => {
    const res = await revision(setup().app).set("Authorization", "Bearer forged.jwt.token");
    expectEnvelope(res, 401, "UNAUTHENTICATED");
  });

  it("returns 503 when the verifier cannot reach Supabase", async () => {
    const { app } = setup(async () => {
      throw AppError.upstreamUnavailable();
    });
    const res = await revision(app).set("Authorization", "Bearer token-a");
    expectEnvelope(res, 503, "UPSTREAM_UNAVAILABLE");
  });

  it("never logs the bearer token", async () => {
    const { app, text } = setup();
    await revision(app).set("Authorization", "Bearer TOKEN-SECRET-123");
    expect(text()).not.toContain("TOKEN-SECRET-123");
  });
});

describe("createSupabaseTokenVerifier", () => {
  it("fails closed with UPSTREAM_UNAVAILABLE when Supabase is unreachable", async () => {
    // Port 1 refuses connections immediately: a real network failure, no mocks.
    const env = loadEnv({ ...validEnvSource, SUPABASE_URL: "http://127.0.0.1:1" });
    await expect(createSupabaseTokenVerifier(env)("any.jwt.token")).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
    });
  });
});

describe("getAuth", () => {
  it("throws UNAUTHENTICATED when requireAuth did not run", () => {
    expect(() => getAuth({} as express.Request)).toThrow(AppError);
  });
});

describe.each([
  ["chat", createChatRateLimit],
  ["upload", createUploadRateLimit],
])("%s rate limit", (_name, createLimit) => {
  function limitedApp() {
    const app = express();
    app.use(pinoHttp({ logger: createCaptureLogger().logger, genReqId, serializers }));
    app.get("/limited", requireAuth(fakeVerify), createLimit(), (req, res) => {
      res.json({ userId: getAuth(req).userId });
    });
    app.use(errorHandler);
    return app;
  }

  it("allows 10 requests per minute per user, then returns the 429 envelope", async () => {
    const app = limitedApp();
    for (let i = 0; i < 10; i++) {
      const ok = await request(app).get("/limited").set("Authorization", "Bearer token-a");
      expect(ok.status).toBe(200);
    }
    const limited = await request(app).get("/limited").set("Authorization", "Bearer token-a");
    expectEnvelope(limited, 429, "RATE_LIMITED");
    expect(limited.headers["retry-after"]).toBeDefined();

    // Keyed by user id: another user from the same IP is unaffected.
    const other = await request(app).get("/limited").set("Authorization", "Bearer token-b");
    expect(other.status).toBe(200);
    expect(other.body).toEqual({ userId: USER_B });
  });
});
