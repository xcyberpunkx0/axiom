import { rateLimit } from "express-rate-limit";
import { AppError } from "../shared/errors";
import { getAuth } from "./auth";

const CHAT_PER_MINUTE = 10;
const UPLOADS_PER_MINUTE = 10;

/**
 * Mount after requireAuth. Each call gets its own store, so create limiters
 * once per router, not per request.
 * ponytail: in-memory store, per process; switch to a shared store when the API runs more than one instance.
 */
function perUserRateLimit(limit: number) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    keyGenerator: (req) => getAuth(req).userId,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(AppError.rateLimited()),
    // The key is the verified user id, never the client IP, so proxy headers don't matter.
    validate: { xForwardedForHeader: false },
  });
}

export const createChatRateLimit = () => perUserRateLimit(CHAT_PER_MINUTE);
export const createUploadRateLimit = () => perUserRateLimit(UPLOADS_PER_MINUTE);
