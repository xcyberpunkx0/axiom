import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { Env } from "./config/env";
import { errorHandler } from "./middleware/error-handler";
import { notFound } from "./middleware/not-found";
import { genReqId } from "./middleware/request-id";
import { healthRouter } from "./routes/health";
import { serializers, type Logger } from "./shared/logger";

export function createApp({ env, logger }: { env: Env; logger: Logger }) {
  const app = express();

  app.use(pinoHttp({ logger, genReqId, serializers }));
  app.use(helmet());
  // Array form: a non-matching Origin gets no Access-Control-Allow-Origin header.
  app.use(cors({ origin: [env.WEB_ORIGIN] }));
  app.use(express.json({ limit: "64kb" }));

  app.use(healthRouter);
  app.use("/api/v1", express.Router());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
