import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../config/env";
import { NO_SESSION } from "../infrastructure/supabase";

/**
 * Service-role client: bypasses RLS. Repositories only (ESLint blocks every
 * other importer), and every write must filter by the verified user_id.
 */
export function createServiceClient(env: Env): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: NO_SESSION });
}
