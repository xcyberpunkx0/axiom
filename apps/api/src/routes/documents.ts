import type { DocumentDto, DocumentListResponse } from "@axiom/contracts";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import type { Env } from "../config/env";
import { createUserClient, type TokenVerifier } from "../infrastructure/supabase";
import { getAuth, requireAuth } from "../middleware/auth";
import { createUploadRateLimit } from "../middleware/rate-limit";
import { findDocument, listDocuments } from "../repositories/document-repository";
import type { UploadDocument } from "../services/document-service";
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

export function documentsRouter({
  env,
  verifyToken,
  uploadDocument,
}: {
  env: Env;
  verifyToken: TokenVerifier;
  uploadDocument: UploadDocument;
}) {
  const router = Router();
  const auth = requireAuth(verifyToken);

  async function getOwned(
    db: ReturnType<typeof createUserClient>,
    userId: string,
    id: unknown,
  ): Promise<DocumentDto> {
    const documentId = z.uuid().safeParse(id);
    const document = documentId.success ? await findDocument(db, userId, documentId.data) : null;
    if (!document) throw AppError.notFound("Document not found");
    return document;
  }

  router.get("/documents", auth, async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    const documents = await listDocuments(createUserClient(env, accessToken), userId);
    res.json({ documents } satisfies DocumentListResponse);
  });

  router.get("/documents/:id", auth, async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    res.json(await getOwned(createUserClient(env, accessToken), userId, req.params.id));
  });

  // Order matters: nothing is buffered for a caller who is signed out or over the limit.
  router.post(
    "/documents",
    auth,
    createUploadRateLimit(),
    receiveFile(env.MAX_FILE_SIZE_MB),
    async (req, res) => {
      const { userId, accessToken } = getAuth(req);
      if (!req.file) throw AppError.badRequest("Send one PDF in the `file` field.");

      const db = createUserClient(env, accessToken);
      const { originalname: filename, buffer: file } = req.file;
      const { documentId, created } = await uploadDocument({ userId, db, filename, file });
      res.status(created ? 202 : 200).json(await getOwned(db, userId, documentId));
    },
  );

  return router;
}
