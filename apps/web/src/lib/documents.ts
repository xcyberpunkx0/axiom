import {
  DocumentListResponse,
  type Citation,
  type DocumentDto,
  type DocumentStatus,
  type VersionDto,
} from "@axiom/contracts";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api-client";

export const DOCUMENTS_KEY = ["documents"];

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  processing: "Processing",
  ready: "Ready",
  updating: "Updating",
  failed: "Failed",
  update_failed: "Update failed",
};

export const isBusy = ({ status }: DocumentDto) => status === "processing" || status === "updating";

export function useDocuments() {
  return useQuery({
    queryKey: DOCUMENTS_KEY,
    queryFn: async () => (await apiFetch("/api/v1/documents", DocumentListResponse)).documents,
    refetchInterval: ({ state }) => (state.data?.some(isBusy) ? 2000 : false),
  });
}

/** Blank pages also lower the indexed count, so only skipped pages are worth a note. */
export function pagesNote({ pageCount, indexedPageCount, skippedPageCount }: VersionDto) {
  if (!skippedPageCount || pageCount === null || indexedPageCount === null) return null;
  return `${indexedPageCount} of ${pageCount} pages indexed`;
}

const FAILURES = new Map([
  ["UNREADABLE_PDF", "This PDF is damaged and can't be read. Upload another copy."],
  ["ENCRYPTED_PDF", "This PDF has a password. Remove it, then upload the file again."],
  ["TOO_MANY_PAGES", "This PDF has too many pages. Split it into smaller files."],
  ["NO_CONTENT", "This PDF has no text that can be read."],
  ["VISION_TRUNCATED", "A page has more text than can be read at once. Split up that page."],
  ["VISION_REFUSED", "The AI model declined to read a page of this PDF."],
  ["AI_REQUEST_REJECTED", "The AI model couldn't process this PDF. Upload another copy."],
  ["AI_UNAVAILABLE", "The AI service didn't respond. Retry in a few minutes."],
  ["STORAGE_UNAVAILABLE", "The file couldn't be loaded. Retry in a few minutes."],
]);

/** What went wrong with a version and what to do about it. */
export function failureMessage(code: string | null): string {
  return FAILURES.get(code ?? "") ?? "Something went wrong while reading this PDF. Retry it.";
}

const MAX_FILE_MB = 20;

/** Catches a hopeless upload before it is sent. The API makes its own checks. */
export function fileProblem({ name, size }: Pick<File, "name" | "size">): string | null {
  if (!name.toLowerCase().endsWith(".pdf")) return `${name} isn't a PDF. Choose a PDF file.`;
  if (size > MAX_FILE_MB * 1024 * 1024) return `${name} is larger than ${MAX_FILE_MB} MB.`;
  return null;
}

/** What to tell a screen reader when the list changes. */
export function statusChanges(before: DocumentDto[], after: DocumentDto[]): string {
  const changed = after.filter((a) => before.find((b) => b.id === a.id)?.status !== a.status);
  const deleted = before.filter((b) => !after.some((a) => a.id === b.id));
  return [
    ...changed.map((d) => `${d.title}: ${STATUS_LABEL[d.status]}.`),
    ...deleted.map((d) => `${d.title}: Deleted.`),
  ].join(" ");
}

/**
 * True once any cited version stops being searchable: the same rule as the database's
 * `versions_still_active`. Unknown until the list has loaded.
 */
export function isOutdated(citations: Citation[], documents: DocumentDto[] | undefined): boolean {
  if (!documents) return false;
  return citations.some(({ documentId, versionId }) => {
    const document = documents.find(({ id }) => id === documentId);
    return document?.status !== "ready" || document.activeVersion?.id !== versionId;
  });
}
