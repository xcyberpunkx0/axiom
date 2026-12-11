"use client";

import { DocumentDto } from "@axiom/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useRef, type ComponentProps } from "react";
import { z } from "zod";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import { errorMessage } from "@/lib/api-response";
import {
  DOCUMENTS_KEY,
  failureMessage,
  fileProblem,
  isBusy,
  pagesNote,
  STATUS_LABEL,
  useDocuments,
} from "@/lib/documents";

/** Takes a message about the last action, or null to clear it. */
type OnNotice = (text: string | null) => void;

export function Library({ onNotice }: { onNotice: OnNotice }) {
  const { data: documents, error, refetch } = useDocuments();
  const heading = useRef<HTMLHeadingElement>(null);
  const upload = useAction(onNotice);

  function uploadFile(file: File) {
    upload.mutate(async () => {
      const known = documents?.map(({ id }) => id);
      const document = await sendFile("/api/v1/documents", file);
      // For a file it already has, the API answers with that document.
      if (known?.includes(document.id)) onNotice(`${document.title} is already in your documents.`);
    });
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {/* The drawer's close button sits in the top right corner. */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b pr-4 pl-4 in-data-[slot=sheet-content]:pr-12">
        <h2 ref={heading} tabIndex={-1} className="font-medium outline-none">
          Documents
        </h2>
        <FileButton
          size="sm"
          onNotice={onNotice}
          onFile={uploadFile}
          disabled={!documents || upload.isPending}
        >
          {upload.isPending ? "Uploading…" : "Upload"}
        </FileButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!documents && !error && <p className="p-4 text-muted-foreground">Loading documents…</p>}
        {!documents && error && (
          <div className="space-y-2 p-4">
            <p className="text-destructive">{errorMessage(error)}</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        )}
        {documents?.length === 0 && (
          <div className="space-y-1 p-4">
            <p>Upload a PDF to ask questions about it.</p>
            <p className="text-muted-foreground">Up to 20 MB and 300 pages.</p>
          </div>
        )}
        <ul className="divide-y">
          {documents?.map((document) => (
            <Row
              key={document.id}
              document={document}
              onNotice={onNotice}
              // The button that had focus goes with the row.
              onDeleted={() => heading.current?.focus()}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

function Row({
  document,
  onNotice,
  onDeleted,
}: {
  document: DocumentDto;
  onNotice: OnNotice;
  onDeleted: () => void;
}) {
  const { id, title, status, activeVersion, pendingVersion } = document;
  const path = `/api/v1/documents/${id}`;
  const replace = useAction(onNotice);
  const retry = useAction(onNotice);
  const remove = useAction(onNotice);
  const pending = replace.isPending || retry.isPending || remove.isPending;

  const busy = isBusy(document);
  const failed = status === "failed" || status === "update_failed";
  const version = activeVersion ?? pendingVersion;
  const note = activeVersion && pagesNote(activeVersion);

  return (
    <li className="space-y-1.5 px-4 py-3">
      <p className="truncate font-medium" title={title}>
        {title}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${
            failed ? "border-destructive/40 text-destructive" : ""
          }`}
        >
          {busy && <LoaderCircle aria-hidden className="size-3 animate-spin" />}
          {STATUS_LABEL[status]}
        </span>
        {version && (
          <span>
            <span className="sr-only">Version {version.versionNumber}</span>
            <span aria-hidden>v{version.versionNumber}</span>
          </span>
        )}
        {note && <span className="text-warning">{note}</span>}
      </div>
      {failed && (
        <p className="text-xs text-destructive">
          {failureMessage(pendingVersion?.errorCode ?? null)}
        </p>
      )}
      {status === "updating" && (
        <p className="text-xs text-muted-foreground">
          Not searched until the new version is ready.
        </p>
      )}
      {status === "update_failed" && (
        <p className="text-xs text-muted-foreground">
          Not searched until you retry or upload a new version.
        </p>
      )}
      <div className="-ml-2 flex flex-wrap text-muted-foreground">
        {failed && (
          <Button
            variant="ghost"
            size="xs"
            disabled={pending}
            aria-label={`Retry ${title}`}
            onClick={() =>
              retry.mutate(() => apiFetch(`${path}/retry`, DocumentDto, { method: "POST" }))
            }
          >
            Retry
          </Button>
        )}
        {!busy && (
          <FileButton
            variant="ghost"
            size="xs"
            disabled={pending}
            aria-label={`Upload new version of ${title}`}
            onNotice={onNotice}
            onFile={(file) => replace.mutate(() => sendFile(`${path}/versions`, file))}
          >
            {replace.isPending ? "Uploading…" : "Upload new version"}
          </FileButton>
        )}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="xs" disabled={pending} aria-label={`Delete ${title}`}>
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="wrap-anywhere">Delete {title}?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes every version of the document. You can’t undo it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() =>
                  remove.mutate(async () => {
                    await apiFetch(path, z.undefined(), { method: "DELETE" });
                    onDeleted();
                  })
                }
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </li>
  );
}

function FileButton({
  onFile,
  onNotice,
  ...props
}: {
  onFile: (file: File) => void;
  onNotice: OnNotice;
} & ComponentProps<typeof Button>) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <>
      <Button {...props} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Choosing the same file again must still fire a change.
          event.target.value = "";
          if (!file) return;
          const problem = fileProblem(file);
          if (problem) onNotice(problem);
          else onFile(file);
        }}
      />
    </>
  );
}

function useAction(onNotice: OnNotice) {
  const queryClient = useQueryClient();
  // These callbacks run even if the drawer holding the button has been closed.
  return useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onMutate: () => onNotice(null),
    onError: (err) => onNotice(errorMessage(err)),
    // Awaited, so a button stays disabled until the list shows the result.
    onSettled: () => queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY }),
  });
}

function sendFile(path: string, file: File) {
  const body = new FormData();
  body.set("file", file);
  return apiFetch(path, DocumentDto, { method: "POST", body });
}
