import type { ErrorEnvelope } from "@axiom/contracts";
import type { ErrorRequestHandler } from "express";
import { AppError } from "../shared/errors";

/** body-parser errors carry `type` and the raw body: map them, never log them. */
function isBodyParserError(err: unknown): err is { type: string; status: number } {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { type?: unknown }).type === "string" &&
    typeof (err as { status?: unknown }).status === "number"
  );
}

function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) return err;
  if (isBodyParserError(err)) {
    if (err.type === "entity.too.large") return AppError.payloadTooLarge();
    if (err.status >= 400 && err.status < 500) return AppError.badRequest("Malformed request body");
  }
  return null;
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let appError = toAppError(err);
  if (!appError) {
    // Unknown errors may hold internals: log through the restricted serializer
    // and send the client only a generic message.
    req.log.error({ err }, "unhandled error");
    appError = AppError.internal();
  }

  const body: ErrorEnvelope = {
    error: { code: appError.code, message: appError.message, requestId: String(req.id) },
  };
  res.status(appError.status).json(body);
};
