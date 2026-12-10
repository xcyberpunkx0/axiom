-- =============================================================================
-- Axiom: explicit table privileges for the Data API roles
--
-- Grants are explicit so access never depends on project defaults. Newer
-- Supabase projects no longer grant table privileges to anon, authenticated or
-- service_role automatically; the init migration assumed they did, so RLS reads
-- and service-role writes both failed with 42501.
--
-- Least privilege:
--   authenticated  SELECT only; RLS limits it to the caller's own rows. Write
--                  privileges stay revoked (init migration).
--   service_role   the API's repositories and the ingestion worker write
--                  documents, versions and chunks. workspace_state is written
--                  only by the bump_workspace_revision trigger (security definer).
--   anon           nothing.
-- =============================================================================

grant select on
  public.documents, public.document_versions, public.document_chunks, public.workspace_state
  to authenticated;

grant select, insert, update, delete on
  public.documents, public.document_versions, public.document_chunks
  to service_role;
