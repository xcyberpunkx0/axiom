import { ErrorEnvelope } from "@axiom/contracts";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { loadEnv } from "../config/env";
import type { DocumentService } from "../services/document-service";
import { AppError } from "../shared/errors";
import { createCaptureLogger, noChat, noDocuments, validEnvSource } from "../testing";

// Reading documents back needs RLS, so the 200 and 202 responses are covered
// in integration/documents.integration.ts.

const USER = "00000000-0000-4000-8000-00000000000a";
const VERSION = "00000000-0000-4000-8000-00000000000b";
const MEGABYTE = 1024 * 1024;

function setup() {
  const capture = createCaptureLogger();
  const uploadDocument = vi.fn<DocumentService["upload"]>(async () => {
    throw AppError.unsupportedFile("This file is not a PDF.");
  });
  const fileUrl = vi.fn<DocumentService["fileUrl"]>(async () => "https://files/secret-link");
  const app = createApp({
    env: loadEnv({ ...validEnvSource, MAX_FILE_SIZE_MB: "1" }),
    logger: capture.logger,
    documents: { ...noDocuments, upload: uploadDocument, fileUrl },
    answerQuestion: noChat,
    verifyToken: async (token) => (token === "token" ? USER : null),
  });
  const post = () => request(app).post("/api/v1/documents").set("Authorization", "Bearer token");
  return { app, post, uploadDocument, fileUrl, ...capture };
}

function expectEnvelope(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(ErrorEnvelope.parse(res.body).error.code).toBe(code);
}

describe("POST /api/v1/documents", () => {
  it("passes the file, its UTF-8 name and the verified user to the service", async () => {
    const { post, uploadDocument } = setup();
    const file = Buffer.alloc(MEGABYTE, "x"); // exactly the limit is allowed
    const res = await post().attach("file", file, "Résumé 履歴.pdf");

    expectEnvelope(res, 415, "UNSUPPORTED_FILE");
    expect(res.body.error.message).toBe("This file is not a PDF.");
    expect(uploadDocument).toHaveBeenCalledOnce();
    const input = uploadDocument.mock.calls[0]?.[0];
    expect(input).toMatchObject({ userId: USER, filename: "Résumé 履歴.pdf" });
    expect(input?.file.equals(file)).toBe(true);
  });

  it("rejects a file one byte over the limit with 413", async () => {
    const { post, uploadDocument } = setup();
    const res = await post().attach("file", Buffer.alloc(MEGABYTE + 1), "big.pdf");
    expectEnvelope(res, 413, "PAYLOAD_TOO_LARGE");
    expect(uploadDocument).not.toHaveBeenCalled();
  });

  it.each<[string, (req: request.Test) => request.Test]>([
    ["no body", (req) => req],
    ["a JSON body", (req) => req.send({ file: "x" })],
    ["the wrong field name", (req) => req.attach("document", Buffer.from("x"), "a.pdf")],
    ["a text field called file", (req) => req.field("file", "%PDF-")],
    [
      "two files",
      (req) =>
        req.attach("file", Buffer.from("x"), "a.pdf").attach("file", Buffer.from("x"), "b.pdf"),
    ],
    [
      "a multipart body with no boundary",
      (req) => req.set("Content-Type", "multipart/form-data").send("x"),
    ],
    [
      "a cut-off multipart body",
      (req) =>
        req
          .set("Content-Type", "multipart/form-data; boundary=b")
          .send('--b\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\nx'),
    ],
  ])("rejects %s with 400", async (_name, build) => {
    const { post, uploadDocument } = setup();
    expectEnvelope(await build(post()), 400, "BAD_REQUEST");
    expect(uploadDocument).not.toHaveBeenCalled();
  });

  it("limits uploads per minute", async () => {
    const { post } = setup();
    for (let i = 0; i < 10; i++) expect((await post()).status).toBe(400);
    expectEnvelope(await post(), 429, "RATE_LIMITED");
  });

  it("never logs the file name or contents", async () => {
    const { post, text } = setup();
    await post().attach("file", Buffer.from("secret-contents"), "secret-name.pdf");
    expect(text()).toContain("request completed");
    expect(text()).not.toMatch(/secret-(name|contents)/);
  });
});

describe("authentication", () => {
  it("rejects a signed-out upload before reading the body", async () => {
    const { app, uploadDocument } = setup();
    const res = await request(app)
      .post("/api/v1/documents")
      .attach("file", Buffer.from("x"), "a.pdf");
    expectEnvelope(res, 401, "UNAUTHENTICATED");
    expect(uploadDocument).not.toHaveBeenCalled();
  });

  it.each(["/api/v1/documents", `/api/v1/documents/${USER}`])("GET %s needs a token", async (p) => {
    expectEnvelope(await request(setup().app).get(p), 401, "UNAUTHENTICATED");
  });
});

describe("POST /api/v1/documents/:id/versions", () => {
  const versions = (app: ReturnType<typeof setup>["app"], id: string) =>
    request(app).post(`/api/v1/documents/${id}/versions`);

  it("needs a token", async () => {
    expectEnvelope(await versions(setup().app, USER), 401, "UNAUTHENTICATED");
  });

  it("returns 404 for an id that is not a UUID", async () => {
    const res = await versions(setup().app, "nope")
      .set("Authorization", "Bearer token")
      .attach("file", Buffer.from("x"), "a.pdf");
    expectEnvelope(res, 404, "NOT_FOUND");
  });

  it("needs a file within the size limit", async () => {
    const { app } = setup();
    const send = () => versions(app, USER).set("Authorization", "Bearer token");
    expectEnvelope(await send(), 400, "BAD_REQUEST");
    const big = await send().attach("file", Buffer.alloc(MEGABYTE + 1), "big.pdf");
    expectEnvelope(big, 413, "PAYLOAD_TOO_LARGE");
  });

  it("shares the upload limit", async () => {
    const { app, post } = setup();
    for (let i = 0; i < 10; i++) await post();
    const res = await versions(app, USER).set("Authorization", "Bearer token");
    expectEnvelope(res, 429, "RATE_LIMITED");
  });
});

describe("POST /api/v1/documents/:id/retry", () => {
  const retry = (app: ReturnType<typeof setup>["app"], id: string) =>
    request(app).post(`/api/v1/documents/${id}/retry`);

  it("needs a token", async () => {
    expectEnvelope(await retry(setup().app, USER), 401, "UNAUTHENTICATED");
  });

  it("returns 404 for an id that is not a UUID", async () => {
    const res = await retry(setup().app, "nope").set("Authorization", "Bearer token");
    expectEnvelope(res, 404, "NOT_FOUND");
  });

  it("shares the upload limit", async () => {
    const { app, post } = setup();
    for (let i = 0; i < 10; i++) await post();
    const res = await retry(app, "nope").set("Authorization", "Bearer token");
    expectEnvelope(res, 429, "RATE_LIMITED");
  });
});

describe("DELETE /api/v1/documents/:id", () => {
  it("needs a token", async () => {
    const res = await request(setup().app).delete(`/api/v1/documents/${USER}`);
    expectEnvelope(res, 401, "UNAUTHENTICATED");
  });

  it("returns 404 for an id that is not a UUID", async () => {
    const res = await request(setup().app)
      .delete("/api/v1/documents/nope")
      .set("Authorization", "Bearer token");
    expectEnvelope(res, 404, "NOT_FOUND");
    expect(res.body.error.message).toBe("Document not found");
  });
});

describe("GET /api/v1/documents/:id", () => {
  it("returns 404 for an id that is not a UUID", async () => {
    const res = await request(setup().app)
      .get("/api/v1/documents/1%27%20or%201=1")
      .set("Authorization", "Bearer token");
    expectEnvelope(res, 404, "NOT_FOUND");
  });
});

describe("GET /api/v1/documents/:id/file", () => {
  const FILE = `${USER}/file?versionId=${VERSION}`;
  const file = (app: ReturnType<typeof setup>["app"], path = FILE) =>
    request(app).get(`/api/v1/documents/${path}`).set("Authorization", "Bearer token");

  it("needs a token", async () => {
    const res = await request(setup().app).get(`/api/v1/documents/${USER}/file`);
    expectEnvelope(res, 401, "UNAUTHENTICATED");
  });

  it("returns a link that is neither cached nor logged", async () => {
    const { app, fileUrl, text } = setup();
    const res = await file(app, `${FILE}&page=7`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: "https://files/secret-link" });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(fileUrl.mock.calls[0]?.[0]).toMatchObject({
      userId: USER,
      documentId: USER,
      versionId: VERSION,
      page: 7,
    });
    expect(text()).not.toContain("secret-link");
  });

  it("starts at page 1 by default", async () => {
    const { app, fileUrl } = setup();
    await file(app);
    expect(fileUrl.mock.calls[0]?.[0]).toMatchObject({ page: 1 });
  });

  it.each(["0", "-1", "1.5", "x", "", "1&page=2"])("rejects page=%s", async (page) => {
    const { app, fileUrl } = setup();
    expectEnvelope(await file(app, `${FILE}&page=${page}`), 400, "VALIDATION_FAILED");
    expect(fileUrl).not.toHaveBeenCalled();
  });

  it.each(["", "?page=1", "?versionId=2", `?versionId=${VERSION}&versionId=${USER}`])(
    "needs one version: %j",
    async (query) => {
      const { app, fileUrl } = setup();
      expectEnvelope(await file(app, `${USER}/file${query}`), 400, "VALIDATION_FAILED");
      expect(fileUrl).not.toHaveBeenCalled();
    },
  );

  it("returns 410 when the cited version has been replaced", async () => {
    const { app, fileUrl } = setup();
    fileUrl.mockRejectedValueOnce(AppError.sourceReplaced());
    expectEnvelope(await file(app), 410, "SOURCE_REPLACED");
  });

  it("returns 404 for an id that is not a UUID", async () => {
    const { app, fileUrl } = setup();
    const res = await file(app, `nope/file?versionId=${VERSION}`);
    expectEnvelope(res, 404, "NOT_FOUND");
    expect(res.body.error.message).toBe("Document not found");
    expect(fileUrl).not.toHaveBeenCalled();
  });
});
