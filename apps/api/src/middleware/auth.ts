import type { Request, RequestHandler } from "express";
import type { TokenVerifier } from "../infrastructure/supabase";
import { AppError } from "../shared/errors";

export interface AuthContext {
  userId: string;
  accessToken: string;
}

// Keyed by request instead of augmenting Express's types; entries die with the request.
const contexts = new WeakMap<Request, AuthContext>();

// RFC 6750 b64token.
const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;

/** Identity comes only from a token the Auth server verified. */
export function requireAuth(verify: TokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const accessToken = BEARER.exec(req.get("authorization") ?? "")?.[1];
    if (!accessToken) throw AppError.unauthenticated();

    const userId = await verify(accessToken);
    if (!userId) throw AppError.unauthenticated("Invalid or expired session");

    contexts.set(req, { userId, accessToken });
    next();
  };
}

/** Fails closed: a route that forgot requireAuth gets 401, not an anonymous user. */
export function getAuth(req: Request): AuthContext {
  const context = contexts.get(req);
  if (!context) throw AppError.unauthenticated();
  return context;
}
