"use client";

import { DocumentFileResponse, type Citation } from "@axiom/contracts";
import gsap from "gsap";
import { ExternalLink, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import { ApiError, errorMessage } from "@/lib/api-response";
import { useMotion } from "@/lib/motion";

/** The numbered chip: the same number marks a claim and its passage. */
export const citationChip =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/8 px-1.5 text-[11px] font-semibold text-primary tabular-nums";

export function SourcesPanel({
  citations,
  selected,
}: {
  citations: Citation[];
  selected: number | null;
}) {
  const selectedItem = useRef<HTMLLIElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    selectedItem.current?.scrollIntoView({ block: "nearest" });
  }, [citations, selected]);
  // A short pulse on the source that was clicked. The ring that marks it stays either way.
  useMotion(
    (reduce) => {
      const pulse = selectedItem.current?.querySelector("[data-pulse]");
      if (!pulse || reduce) return;
      gsap
        .timeline()
        .fromTo(pulse, { opacity: 0 }, { opacity: 1, duration: 0.15, ease: "power2.out" })
        .to(pulse, { opacity: 0, duration: 0.4, ease: "power2.out" });
    },
    { scope: list, dependencies: [citations, selected] },
  );

  if (citations.length === 0) {
    return (
      <p className="px-4 py-3 text-muted-foreground">
        Select a numbered citation in an answer to see the passage it comes from.
      </p>
    );
  }

  return (
    <ul
      ref={list}
      className="min-h-0 w-full flex-1 space-y-3 overflow-y-auto p-4 motion-safe:scroll-smooth"
    >
      {citations.map((citation) => {
        const isSelected = citation.n === selected;
        return (
          <li
            key={citation.n}
            ref={isSelected ? selectedItem : undefined}
            data-selected={isSelected}
            tabIndex={-1}
            className="relative space-y-3 rounded-2xl bg-card p-4 shadow-soft ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring data-[selected=true]:ring-2 data-[selected=true]:ring-foreground/25"
          >
            <span
              data-pulse
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-2xl bg-foreground/6 opacity-0"
            />
            <div className="flex items-start gap-2">
              <span className={citationChip}>{citation.n}</span>
              <div className="min-w-0">
                <h3 className="font-medium wrap-anywhere">{citation.documentTitle}</h3>
                <p className="text-xs text-muted-foreground">
                  Version {citation.version}, page {citation.page}
                </p>
              </div>
            </div>
            <blockquote className="border-l-2 border-primary py-1 pl-3 leading-relaxed whitespace-pre-wrap">
              <mark className="verified">{citation.excerpt}</mark>
            </blockquote>
            {citation.extractionMethod === "vision" && (
              <p className="flex items-start gap-1.5 rounded-lg bg-warning/10 px-2 py-1.5 text-xs text-warning">
                <Sparkles aria-hidden className="mt-px size-3.5 shrink-0" />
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
        className="h-auto gap-1 px-0"
        disabled={opening}
        onClick={() => void open()}
      >
        Open original page
        <ExternalLink aria-hidden className="size-3" />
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
