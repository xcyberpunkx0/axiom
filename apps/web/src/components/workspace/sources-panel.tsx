"use client";

import { DocumentFileResponse, type Citation } from "@axiom/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import { ApiError, errorMessage } from "@/lib/api-response";

/** The numbered chip: the same number marks a claim and its passage. */
export const citationChip =
  "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm bg-primary/10 px-1 text-[11px] font-medium text-primary tabular-nums";

export function SourcesPanel({
  citations,
  selected,
}: {
  citations: Citation[];
  selected: number | null;
}) {
  const selectedItem = useRef<HTMLLIElement>(null);
  useEffect(
    () => selectedItem.current?.scrollIntoView({ block: "nearest" }),
    [citations, selected],
  );

  if (citations.length === 0) {
    return (
      <p className="p-4 text-muted-foreground">
        Select a numbered citation in an answer to see the passage it comes from.
      </p>
    );
  }

  return (
    <ul className="min-h-0 w-full flex-1 space-y-1 overflow-y-auto p-2 motion-safe:scroll-smooth in-data-[slot=sheet-content]:pt-12">
      {citations.map((citation) => {
        const isSelected = citation.n === selected;
        return (
          <li
            key={citation.n}
            ref={isSelected ? selectedItem : undefined}
            data-selected={isSelected}
            tabIndex={-1}
            className="space-y-2 rounded-md p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring data-[selected=true]:bg-primary/5"
          >
            <div className="flex items-baseline gap-2">
              <span className={citationChip}>{citation.n}</span>
              <h3 className="min-w-0 font-medium wrap-anywhere">{citation.documentTitle}</h3>
            </div>
            <p className="text-muted-foreground">
              Version {citation.version}, page {citation.page}
            </p>
            <blockquote className="border-l-2 pl-3 whitespace-pre-wrap">
              {citation.excerpt}
            </blockquote>
            {citation.extractionMethod === "vision" && (
              <p className="text-xs text-warning">
                AI-transcribed content. Verify against the original page.
              </p>
            )}
            <OpenPage citation={citation} />
          </li>
        );
      })}
    </ul>
  );
}

function OpenPage({ citation }: { citation: Citation }) {
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function open() {
    // Opened inside the click, before any await, or the browser treats it as a pop-up.
    const tab = window.open("", "_blank");
    if (!tab) {
      setProblem("Your browser blocked the new tab. Allow pop-ups for this site, then try again.");
      return;
    }
    tab.opener = null;
    setOpening(true);
    setProblem(null);
    try {
      const query = new URLSearchParams({
        versionId: citation.versionId,
        page: String(citation.page),
      });
      const { url } = await apiFetch(
        `/api/v1/documents/${citation.documentId}/file?${query}`,
        DocumentFileResponse,
      );
      // The signed link already ends in #page=N.
      tab.location.href = url;
    } catch (err) {
      tab.close();
      setProblem(openProblem(err));
    } finally {
      setOpening(false);
    }
  }

  return (
    <div>
      <Button
        variant="link"
        size="xs"
        className="h-auto px-0"
        disabled={opening}
        onClick={() => void open()}
      >
        Open original page
      </Button>
      <p aria-live="polite" className="text-xs text-destructive empty:hidden">
        {problem}
      </p>
    </div>
  );
}

function openProblem(err: unknown): string {
  if (err instanceof ApiError && err.status === 410) return "This source has been replaced.";
  if (err instanceof ApiError && err.status === 404) return "This document has been deleted.";
  return errorMessage(err);
}
