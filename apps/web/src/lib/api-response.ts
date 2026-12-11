import { ErrorEnvelope, type ErrorCode } from "@axiom/contracts";
import type { z } from "zod";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// Parses a success body with `schema`, or turns the error envelope into an ApiError.
// Anything off-contract (proxy HTML, truncated JSON) becomes INTERNAL, never a crash.
export async function parseApiResponse<S extends z.ZodType>(
  res: Response,
  schema: S,
): Promise<z.infer<S>> {
  const body: unknown = await res.json().catch(() => undefined);

  if (res.ok) {
    const parsed = schema.safeParse(body);
    if (parsed.success) return parsed.data;
    throw new ApiError(res.status, "INTERNAL", "Unexpected response from the server", null);
  }

  const envelope = ErrorEnvelope.safeParse(body);
  if (envelope.success) {
    const { code, message, requestId } = envelope.data.error;
    throw new ApiError(res.status, code, message, requestId);
  }
  throw new ApiError(res.status, "INTERNAL", `Request failed (${res.status})`, null);
}

/** The text to show for a failed call. API messages are written for users; other errors are not. */
export function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Couldn't reach Axiom. Check your connection and try again.";
}
