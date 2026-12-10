import { WorkspaceRevisionResponse } from "@axiom/contracts";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Takes the user-scoped client: RLS limits the read to the caller's row, and
 * the explicit user_id filter keeps it correct even if a policy changes.
 */
export async function getWorkspaceRevision(db: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await db
    .from("workspace_state")
    .select("revision")
    .eq("user_id", userId)
    .maybeSingle();
  // Code only: PostgREST messages can echo query details.
  if (error) throw new Error(`workspace_state read failed (${error.code})`);
  // No row until the user's first document change.
  return data ? WorkspaceRevisionResponse.parse(data).revision : 0;
}
