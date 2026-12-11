import type { ErrorEnvelope } from "@axiom/contracts";
import type { ErrorRequestHandler, Request } from "express";
import { AppError, RetryableError } from "../shared/errors";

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
  // Its message is for the log: it names the provider.
  if (err instanceof RetryableError) return AppError.upstreamUnavailable();
  if (isBodyParserError(err)) {
    if (err.type === "entity.too.large") return AppError.payloadTooLarge();
    if (err.status >= 400 && err.status < 500) return AppError.badRequest("Malformed request body");
  }
  return null;
}

/** What the client is told about any error. Anything unexpected is logged here and sent as a generic message. */
export function toErrorEnvelope(
  err: unknown,
  req: Request,
): { status: number; body: ErrorEnvelope } {
  let appError = toAppError(err);
  if (!appError) {
    // Unknown errors may hold internals: log through the restricted serializer
    // and send the client only a generic message.
    req.log.error({ err }, "unhandled error");
    appError = AppError.internal();
  }
  const { status, code, message } = appError;
  return { status, body: { error: { code, message, requestId: String(req.id) } } };
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const { status, body } = toErrorEnvelope(err, req);
  res.status(status).json(body);
};
