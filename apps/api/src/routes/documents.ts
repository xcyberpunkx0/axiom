import type { DocumentDto, DocumentFileResponse, DocumentListResponse } from "@axiom/contracts";
import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import type { Env } from "../config/env";
import { createUserClient, type TokenVerifier } from "../infrastructure/supabase";
import { getAuth, requireAuth } from "../middleware/auth";
import { createUploadRateLimit } from "../middleware/rate-limit";
import { findDocument, listDocuments } from "../repositories/document-repository";
import type { DocumentService } from "../services/document-service";
import { AppError } from "../shared/errors";

/** Reads one file from the multipart field `file` into memory. */
function receiveFile(maxSizeMb: number): RequestHandler {
  const receive = multer({
    storage: multer.memoryStorage(),
    defParamCharset: "utf8",
    limits: { fileSize: maxSizeMb * 1024 * 1024, files: 1, fields: 0 },
  }).single("file");

  return (req, res, next) => {
    receive(req, res, (err: unknown) => {
      if (!err) next();
      else if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE")
        next(AppError.payloadTooLarge(`This file is larger than ${maxSizeMb} MB.`));
      // Nothing is written to disk, so every other failure is a bad request body.
      else next(AppError.badRequest("Malformed upload: send one PDF in the `file` field."));
    });
  };
}

const FileQuery = z.object({
  versionId: z.uuid(),
  page: z.coerce.number().int().min(1).default(1),
});

export function documentsRouter({
  env,
  verifyToken,
  documents,
}: {
  env: Env;
  verifyToken: TokenVerifier;
  documents: DocumentService;
}) {
  const router = Router();
  const auth = requireAuth(verifyToken);
  // One limit for everything that starts processing, which costs money.
  const limited = [auth, createUploadRateLimit()];
  // Order matters: nothing is buffered for a caller who is signed out or over the limit.
  const acceptFile = [...limited, receiveFile(env.MAX_FILE_SIZE_MB)];

  function requireFile(req: Request) {
    if (!req.file) throw AppError.badRequest("Send one PDF in the `file` field.");
    return req.file;
  }

  function parseDocumentId(id: unknown): string {
    const documentId = z.uuid().safeParse(id);
    if (!documentId.success) throw AppError.notFound("Document not found");
    return documentId.data;
  }

  async function getOwned(
    db: ReturnType<typeof createUserClient>,
    userId: string,
    id: unknown,
  ): Promise<DocumentDto> {
    const document = await findDocument(db, userId, parseDocumentId(id));
    if (!document) throw AppError.notFound("Document not found");
    return document;
  }

  router.get("/documents", auth, async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    const found = await listDocuments(createUserClient(env, accessToken), userId);
    res.json({ documents: found } satisfies DocumentListResponse);
  });

  router.get("/documents/:id", auth, async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    res.json(await getOwned(createUserClient(env, accessToken), userId, req.params.id));
  });

  // JSON rather than a redirect: a plain link cannot send the bearer token.
  router.get("/documents/:id/file", auth, async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    const documentId = parseDocumentId(req.params.id);
    const query = FileQuery.safeParse(req.query);
    if (!query.success) {
      throw AppError.validationFailed(
        "`versionId` must be a version id, and `page` a whole number from 1.",
      );
    }
    const db = createUserClient(env, accessToken);
    const url = await documents.fileUrl({ userId, documentId, db, ...query.data });
    res.set("Cache-Control", "no-store").json({ url } satisfies DocumentFileResponse);
  });

  router.post("/documents", acceptFile, async (req: Request, res: Response) => {
    const { userId, accessToken } = getAuth(req);
    const { originalname: filename, buffer: file } = requireFile(req);
    const db = createUserClient(env, accessToken);
    const { documentId, created } = await documents.upload({ userId, db, filename, file });
    res.status(created ? 202 : 200).json(await getOwned(db, userId, documentId));
  });

  router.post("/documents/:id/versions", acceptFile, async (req: Request, res: Response) => {
    const { userId, accessToken } = getAuth(req);
    const { buffer: file } = requireFile(req);
    const db = createUserClient(env, accessToken);
    const { id: documentId } = await getOwned(db, userId, req.params.id);
    await documents.replace({ userId, documentId, file });
    res.status(202).json(await getOwned(db, userId, documentId));
  });

  router.post("/documents/:id/retry", limited, async (req: Request, res: Response) => {
    const { userId, accessToken } = getAuth(req);
    const db = createUserClient(env, accessToken);
    const { id: documentId } = await getOwned(db, userId, req.params.id);
    await documents.retry({ userId, documentId });
    res.status(202).json(await getOwned(db, userId, documentId));
  });

  router.delete("/documents/:id", auth, async (req: Request, res: Response) => {
    const { userId, accessToken } = getAuth(req);
    const db = createUserClient(env, accessToken);
    const { id: documentId } = await getOwned(db, userId, req.params.id);
    await documents.remove({ userId, documentId });
    res.status(204).end();
  });

  return router;
}
