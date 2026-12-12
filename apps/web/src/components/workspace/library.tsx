"use client";

import { DocumentDto } from "@axiom/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { CircleCheck, FileText, LoaderCircle, Plus, TriangleAlert, Upload } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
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
import { enter, useMotion } from "@/lib/motion";

/** Takes a message about the last action, or null to clear it. */
export type OnNotice = (text: string | null) => void;

/** Uploads a new document; shared by the library, the composer's "+" and the drop zone. */
export function useUpload(onNotice: OnNotice) {
  const { data: documents } = useDocuments();
  const upload = useAction(onNotice);

  function uploadFile(file: File) {
    upload.mutate(async () => {
      const known = documents?.map(({ id }) => id);
      const document = await sendFile("/api/v1/documents", file);
      // For a file it already has, the API answers with that document.
      if (known?.includes(document.id)) onNotice(`${document.title} is already in your documents.`);
    });
  }

  return { uploadFile, pending: upload.isPending, disabled: !documents || upload.isPending };
}

export function Library({ onNotice, rail = false }: { onNotice: OnNotice; rail?: boolean }) {
  const { data: documents, error, refetch } = useDocuments();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const upload = useUpload(onNotice);

  // Rows stagger in on first load; a row added later (an upload) fades in on its own.
  const seen = useRef(new Set<string>());
  const ids = documents?.map(({ id }) => id).join() ?? "";
  useMotion(
    (reduce) => {
      const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].filter(
        (row) => !seen.current.has(row.dataset.id ?? ""),
      );
      rows.forEach((row) => seen.current.add(row.dataset.id ?? ""));
      if (rows.length > 0) enter(rows, reduce, {}, 8);
    },
    { scope: list, dependencies: [ids, rail] },
  );

  if (rail) {
    return (
      <div ref={list} className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 py-2">
        <FileButton
          size="icon"
          className="rounded-full"
          aria-label="Upload a PDF"
          onNotice={onNotice}
          onFile={upload.uploadFile}
          disabled={upload.disabled}
        >
          {upload.pending ? <LoaderCircle className="animate-spin" /> : <Plus />}
        </FileButton>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {documents?.map((document) => (
            <li
              key={document.id}
              data-id={document.id}
              title={`${document.title}: ${STATUS_LABEL[document.status]}`}
              className="relative flex size-10 items-center justify-center rounded-xl text-muted-foreground"
            >
              <FileText aria-hidden className="size-4" />
              <span className="sr-only">
                {document.title}: {STATUS_LABEL[document.status]}
              </span>
              <span
                aria-hidden
                className={cn(
                  "absolute right-2 bottom-2 size-1.5 rounded-full",
                  statusTone(document) === "ready" && "bg-success",
                  statusTone(document) === "busy" && "bg-muted-foreground",
                  statusTone(document) === "failed" && "bg-destructive",
                )}
              />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div ref={list} className="flex min-h-0 w-full flex-1 flex-col">
      {/* The drawer's close button sits in the top right corner. */}
      <div className="shrink-0 space-y-3 px-3 pt-2 pb-3 in-data-[slot=sheet-content]:pt-12">
        <FileButton
          variant="outline"
          className="h-10 w-full justify-start gap-2 rounded-full bg-background px-4"
          onNotice={onNotice}
          onFile={upload.uploadFile}
          disabled={upload.disabled}
        >
          {upload.pending ? <LoaderCircle className="animate-spin" /> : <Plus />}
          {upload.pending ? "Uploading…" : "Upload"}
        </FileButton>
        <h2
          ref={heading}
          tabIndex={-1}
          className="px-2 text-xs font-medium text-muted-foreground outline-none"
        >
          Documents
        </h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!documents && !error && (
          <div className="space-y-2 px-1">
            <p className="sr-only">Loading documents…</p>
            {[0, 1, 2].map((i) => (
              <div key={i} aria-hidden className="h-12 rounded-xl bg-muted/70" />
            ))}
          </div>
        )}
        {!documents && error && (
          <div className="space-y-2 px-2">
            <p className="text-destructive">{errorMessage(error)}</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        )}
        {documents?.length === 0 && (
          <div className="space-y-1 px-2">
            <p>Upload a PDF to ask questions about it.</p>
            <p className="text-muted-foreground">Up to 20 MB and 100 pages.</p>
          </div>
        )}
        <ul className="space-y-0.5">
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

/** The big drag-and-drop target shown when there are no documents yet. */
export function DropZone({ onNotice, className }: { onNotice: OnNotice; className?: string }) {
  const upload = useUpload(onNotice);
  const [over, setOver] = useState(false);

  return (
    <div
      data-over={over}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file && !upload.disabled) checkFile(file, onNotice, upload.uploadFile);
      }}
      className={cn(
        "flex flex-col items-center gap-2 rounded-2xl border border-dashed bg-card/60 px-6 py-8 text-center transition-colors data-[over=true]:border-foreground/40 data-[over=true]:bg-muted",
        className,
      )}
    >
      <Upload aria-hidden className="mb-1 size-5 text-muted-foreground" />
      <p className="font-medium">Drop a PDF here</p>
      <p className="text-xs text-muted-foreground">Up to 20 MB and 100 pages.</p>
      <FileButton
        variant="outline"
        size="sm"
        className="mt-2 rounded-full"
        onNotice={onNotice}
        onFile={upload.uploadFile}
        disabled={upload.disabled}
      >
        {upload.pending ? "Uploading…" : "Choose a PDF"}
      </FileButton>
    </div>
  );
}

function statusTone(document: DocumentDto): "ready" | "busy" | "failed" {
  if (document.status === "failed" || document.status === "update_failed") return "failed";
  return isBusy(document) ? "busy" : "ready";
}

function StatusPill({ document }: { document: DocumentDto }) {
  const tone = statusTone(document);
  const Icon = { ready: CircleCheck, busy: LoaderCircle, failed: TriangleAlert }[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
        tone === "ready" && "bg-success/10 text-success",
        tone === "busy" && "bg-muted text-muted-foreground",
        tone === "failed" && "bg-destructive/10 text-destructive",
      )}
    >
      <Icon aria-hidden className={cn("size-3", tone === "busy" && "animate-spin")} />
      {STATUS_LABEL[document.status]}
    </span>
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
    <li data-id={id} className="flex gap-3 rounded-xl px-2 py-2.5 hover:bg-muted/60">
      <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="truncate font-medium" title={title}>
          {title}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusPill document={document} />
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
      </div>
    </li>
  );
}

function checkFile(file: File, onNotice: OnNotice, onFile: (file: File) => void) {
  const problem = fileProblem(file);
  if (problem) onNotice(problem);
  else onFile(file);
}

export function FileButton({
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
          if (file) checkFile(file, onNotice, onFile);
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
