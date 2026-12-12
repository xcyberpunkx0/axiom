"use client";

import { DocumentFileResponse, type Citation } from "@axiom/contracts";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import { ApiError, errorMessage } from "@/lib/api-response";

/** A footnote number after a claim: the same number marks the claim and its passage. */
export const citationMark =
  "mx-px rounded-sm px-0.5 font-mono text-xs font-medium text-primary tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

export function SourcesPanel({
  citations,
  selected,
}: {
  citations: Citation[];
  selected: number | null;
}) {
  const selectedItem = useRef<HTMLLIElement>(null);
  useEffect(() => {
    selectedItem.current?.scrollIntoView({ block: "nearest" });
  }, [citations, selected]);

  if (citations.length === 0) {
    return (
      <p className="px-4 py-3 text-muted-foreground">
        Select a numbered citation in an answer to see the passage it comes from.
      </p>
    );
  }

  return (
    <ol className="min-h-0 w-full flex-1 divide-y overflow-y-auto px-4 motion-safe:scroll-smooth">
      {citations.map((citation) => {
        const isSelected = citation.n === selected;
        return (
          <li
            key={citation.n}
            ref={isSelected ? selectedItem : undefined}
            data-selected={isSelected}
            tabIndex={-1}
            className="-mx-4 grid grid-cols-[1.5rem_1fr] gap-x-1 px-4 py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[selected=true]:bg-muted"
          >
            <span className="pt-px font-mono text-sm font-medium text-primary tabular-nums">
              {citation.n}
            </span>
            <div className="min-w-0 space-y-2">
              <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
                <span className="text-foreground">{citation.documentTitle}</span> · v
                {citation.version} · p.{citation.page}
              </p>
              <blockquote className="leading-relaxed whitespace-pre-wrap">
                <mark className="verified">{citation.excerpt}</mark>
              </blockquote>
              {citation.extractionMethod === "vision" && (
                <p className="flex items-start gap-1.5 text-xs text-warning">
                  <Sparkles aria-hidden className="mt-px size-3.5 shrink-0" />
                  AI-transcribed content. Verify against the original page.
                </p>
              )}
              <OpenPage citation={citation} />
            </div>
          </li>
        );
      })}
    </ol>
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
        className="h-auto gap-1 px-0"
        disabled={opening}
        onClick={() => void open()}
      >
        Open page <span aria-hidden>↗</span>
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
