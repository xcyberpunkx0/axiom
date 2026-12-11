import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { Env } from "./config/env";
import { createSupabaseTokenVerifier, type TokenVerifier } from "./infrastructure/supabase";
import { errorHandler } from "./middleware/error-handler";
import { notFound } from "./middleware/not-found";
import { genReqId } from "./middleware/request-id";
import { chatRouter } from "./routes/chat";
import { documentsRouter } from "./routes/documents";
import { healthRouter } from "./routes/health";
import { workspaceRouter } from "./routes/workspace";
import type { AnswerQuestion } from "./services/chat-service";
import type { UploadDocument } from "./services/document-service";
import { serializers, type Logger } from "./shared/logger";

export function createApp({
  env,
  logger,
  uploadDocument,
  answerQuestion,
  verifyToken = createSupabaseTokenVerifier(env),
}: {
  env: Env;
  logger: Logger;
  uploadDocument: UploadDocument;
  answerQuestion: AnswerQuestion;
  /** Tests inject a fake; production verifies against Supabase Auth. */
  verifyToken?: TokenVerifier;
}) {
  const app = express();

  app.use(pinoHttp({ logger, genReqId, serializers }));
  app.use(helmet());
  // Array form: a non-matching Origin gets no Access-Control-Allow-Origin header.
  app.use(cors({ origin: [env.WEB_ORIGIN] }));
  app.use(express.json({ limit: "64kb" }));

  app.use(healthRouter);
  // Auth is per route, so unknown /api/v1 paths still get 404 rather than 401.
  app.use("/api/v1", workspaceRouter({ env, verifyToken }));
  app.use("/api/v1", documentsRouter({ env, verifyToken, uploadDocument }));
  app.use("/api/v1", chatRouter({ env, verifyToken, answerQuestion }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
