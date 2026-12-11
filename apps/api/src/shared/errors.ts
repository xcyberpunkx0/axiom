import type { ErrorCode } from "@axiom/contracts";

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SOURCE_REPLACED: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_FILE: 415,
  LIMIT_EXCEEDED: 422,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** An error whose message is safe to show the client in the envelope. */
export class AppError extends Error {
  override name = "AppError";
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.status = STATUS[code];
  }

  static badRequest(message = "Malformed request") {
    return new AppError("BAD_REQUEST", message);
  }
  static validationFailed(message = "Request validation failed") {
    return new AppError("VALIDATION_FAILED", message);
  }
  static unauthenticated(message = "Authentication required") {
    return new AppError("UNAUTHENTICATED", message);
  }
  /** Also for resources owned by another user: never reveal that they exist. */
  static notFound(message = "Not found") {
    return new AppError("NOT_FOUND", message);
  }
  static conflict(message = "Not possible right now") {
    return new AppError("CONFLICT", message);
  }
  static sourceReplaced(message = "This source has been replaced.") {
    return new AppError("SOURCE_REPLACED", message);
  }
  static payloadTooLarge(message = "Request body too large") {
    return new AppError("PAYLOAD_TOO_LARGE", message);
  }
  static unsupportedFile(message = "Unsupported file") {
    return new AppError("UNSUPPORTED_FILE", message);
  }
  static limitExceeded(message = "Limit exceeded") {
    return new AppError("LIMIT_EXCEEDED", message);
  }
  static rateLimited(message = "Too many requests") {
    return new AppError("RATE_LIMITED", message);
  }
  static upstreamUnavailable(message = "A required service is unavailable") {
    return new AppError("UPSTREAM_UNAVAILABLE", message);
  }
  static internal(message = "Something went wrong") {
    return new AppError("INTERNAL", message);
  }
}

export type IngestionErrorCode =
  | "UNREADABLE_PDF"
  | "ENCRYPTED_PDF"
  | "TOO_MANY_PAGES"
  | "NO_CONTENT"
  | "VISION_TRUNCATED"
  | "VISION_REFUSED"
  | "AI_REQUEST_REJECTED";

/** A document that cannot be ingested: running the job again would not help. */
export class IngestionError extends Error {
  override name = "IngestionError";

  constructor(
    readonly code: IngestionErrorCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export const RETRYABLE_CODES = ["AI_UNAVAILABLE", "STORAGE_UNAVAILABLE", "INTERNAL"] as const;
export type RetryableErrorCode = (typeof RETRYABLE_CODES)[number];

/** A failure that may pass. The message is logged and stored, so it must be fixed text. */
export class RetryableError extends Error {
  override name = "RetryableError";

  constructor(
    readonly code: RetryableErrorCode,
    message: string = code,
  ) {
    super(message);
  }
}
