-- How much of a version was indexed. Null until the version has been parsed.
-- Warnings describe a usable but incomplete version (e.g. VISION_PAGE_LIMIT_REACHED);
-- error_code stays for failed versions only. Allowed warnings: VersionWarning in
-- packages/contracts.
-- No grants needed: the existing ones cover whole tables.
alter table public.document_versions
  add column indexed_page_count integer check (indexed_page_count >= 0),
  add column vision_page_count  integer check (vision_page_count >= 0),
  add column skipped_page_count integer check (skipped_page_count >= 0),
  add column warnings           text[];
