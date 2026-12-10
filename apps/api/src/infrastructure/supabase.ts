import { createClient, isAuthError, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Env } from "../config/env";
import { AppError } from "../shared/errors";

/** Server-side clients act for one request: never store, refresh or read a session. */
export const NO_SESSION = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
} as const;

/**
 * Resolves an access token to the verified user id, or null if the token is
 * rejected. Throws UPSTREAM_UNAVAILABLE when the answer is unknown.
 */
export type TokenVerifier = (accessToken: string) => Promise<string | null>;

/**
 * Asks the Supabase Auth server about every token (getUser, not local JWT
 * decoding), so a signed-out or deleted user is rejected immediately.
 */
export function createSupabaseTokenVerifier(env: Env): TokenVerifier {
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { auth: NO_SESSION });

  return async (accessToken) => {
    const { data, error } = await client.auth.getUser(accessToken);
    if (error) {
      // 4xx means Auth looked at the token and refused it. Network errors, 5xx
      // and Auth's own 429 mean we don't know: fail closed without blaming the token.
      const status = isAuthError(error) ? error.status : undefined;
      if (status !== undefined && status >= 400 && status < 500 && status !== 429) return null;
      throw AppError.upstreamUnavailable("Authentication service unavailable");
    }
    const userId = z.uuid().safeParse(data.user.id);
    return userId.success ? userId.data : null;
  };
}

/**
 * A client that sends the user's own JWT, so Postgres applies RLS as that user.
 * Use for every read of user data.
 */
export function createUserClient(env: Env, accessToken: string): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: NO_SESSION,
  });
}
