import { z } from "zod";

export const ErrorCode = z.enum([
  "BAD_REQUEST",
  "VALIDATION_FAILED",
  "UNAUTHENTICATED",
  // Also used for other users' resources: never reveal that they exist.
  "NOT_FOUND",
  // The resource is in a state that does not allow this right now.
  "CONFLICT",
  // A citation points at a version that is no longer the active one.
  "SOURCE_REPLACED",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_FILE",
  "LIMIT_EXCEEDED",
  "RATE_LIMITED",
  "UPSTREAM_UNAVAILABLE",
  "INTERNAL",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    requestId: z.string(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
