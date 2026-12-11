import type { z } from "zod";
import { ApiError, parseApiResponse } from "@/lib/api-response";
import { publicEnv } from "@/lib/public-env";
import { createClient } from "@/lib/supabase/client";

// Browser-side call to the Express API with the user's access token.
export async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const {
    data: { session },
  } = await createClient().auth.getSession();
  if (!session) throw new ApiError(401, "UNAUTHENTICATED", "Please sign in again", null);

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${session.access_token}`);

  return fetch(new URL(path, publicEnv.NEXT_PUBLIC_API_URL), { ...init, headers });
}

export async function apiFetch<S extends z.ZodType>(
  path: string,
  schema: S,
  init: RequestInit = {},
): Promise<z.infer<S>> {
  return parseApiResponse(await authorizedFetch(path, init), schema);
}
