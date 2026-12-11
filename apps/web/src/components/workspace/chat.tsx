"use client";

import {
  MAX_QUESTION_CHARS,
  type ChatAnswer,
  type ChatStatusEvent,
  type Citation,
  type HistoryTurn,
  type UnavailableDocument,
} from "@axiom/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { Check, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api-response";
import { askQuestion } from "@/lib/chat";
import { DOCUMENTS_KEY, isOutdated, useDocuments } from "@/lib/documents";
import { citationChip } from "@/components/workspace/sources-panel";

type Turn = {
  id: number;
  question: string;
  stages: ChatStatusEvent[];
  answer: ChatAnswer | null;
  error: string | null;
};

type Answered = Extract<ChatAnswer, { status: "answered" }>;

const NOT_CHECKED: Record<UnavailableDocument["status"], string> = {
  processing: "still processing",
  updating: "still updating",
  failed: "failed to process",
  update_failed: "update failed",
};

export function Chat({ onCite }: { onCite?: (citations: Citation[], n: number) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const request = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const queryClient = useQueryClient();
  const { data: documents } = useDocuments();

  const last = turns.at(-1);
  const running = !!last && !last.answer && !last.error;

  // Leaving the workspace stops the answer, and the work behind it on the server.
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [turns.length]);

  // Greyed out once a cited version is no longer the one searched, so it can't be mistaken
  // for a current answer, or carry an old fact into a follow-up as history.
  const outdated = ({ answer }: Turn) =>
    answer?.status === "answered" && isOutdated(answer.citations, documents);

  function update(id: number, change: (turn: Turn) => Partial<Turn>) {
    setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...change(t) } : t)));
  }

  async function ask(question: string) {
    const id = nextId.current++;
    const history = turns.filter((t) => !outdated(t)).flatMap(historyTurn);
    const controller = new AbortController();
    request.current = controller;
    setTurns((all) => [...all, { id, question, stages: [], answer: null, error: null }]);

    try {
      const answer = await askQuestion({
        question,
        history,
        signal: controller.signal,
        onStatus: (stage) => update(id, (t) => ({ stages: [...t.stages, stage] })),
      });
      // The answer may cite a version activated since the list was fetched. Without a fresh
      // list it would briefly look outdated.
      await queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY });
      update(id, () => ({ answer }));
    } catch (err) {
      if (!controller.signal.aborted) update(id, () => ({ error: errorMessage(err) }));
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const question = draft.trim();
    if (!question || running) return;
    setDraft("");
    void ask(question);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p aria-live="polite" className="sr-only">
        {last && (last.error ?? (last.answer ? "Answer ready." : last.stages.at(-1)?.message))}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-8 px-4 py-6">
          {turns.length === 0 && (
            <div className="space-y-1 pt-10">
              <p className="font-medium">Ask a question about your documents.</p>
              <p className="text-muted-foreground">
                Every answer cites the page it comes from. If your documents don’t say, Axiom says
                so.
              </p>
            </div>
          )}
          {turns.map((turn) => (
            <section key={turn.id} aria-label={turn.question} className="space-y-3">
              <p className="font-medium whitespace-pre-wrap">{turn.question}</p>
              {turn.answer?.status === "answered" && (
                <Answer answer={turn.answer} outdated={outdated(turn)} onCite={onCite} />
              )}
              {turn.answer?.status === "insufficient_evidence" && (
                <p className="text-muted-foreground">{turn.answer.message}</p>
              )}
              {(turn.error || outdated(turn)) && (
                <div className="flex flex-wrap items-center gap-2">
                  {turn.error ? (
                    <p className="text-destructive">{turn.error}</p>
                  ) : (
                    <p className="text-xs text-warning">
                      The documents behind this answer have changed since.
                    </p>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={running}
                    onClick={() => void ask(turn.question)}
                  >
                    Ask again
                  </Button>
                </div>
              )}
              {!turn.answer && !turn.error && <Stages stages={turn.stages} />}
            </section>
          ))}
          <div ref={end} />
        </div>
      </div>
      <form onSubmit={submit} className="mx-auto w-full max-w-3xl space-y-1.5 px-4 pb-4">
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="Question"
            placeholder="Ask about your documents"
            rows={1}
            maxLength={MAX_QUESTION_CHARS}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
            }}
            className="max-h-48 min-h-9 resize-none"
          />
          <Button type="submit" disabled={running || !draft.trim()}>
            Ask
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Chats aren’t saved. Shift+Enter adds a line.
        </p>
      </form>
    </div>
  );
}

function Answer({
  answer,
  outdated,
  onCite,
}: {
  answer: Answered;
  outdated: boolean;
  onCite?: (citations: Citation[], n: number) => void;
}) {
  const byNumber = new Map(answer.citations.map((c) => [c.n, c]));
  const unavailable = answer.unavailableDocuments ?? [];

  return (
    <div className={cn("space-y-2", outdated && "text-muted-foreground")}>
      <p className="leading-relaxed">
        {answer.claims.map((claim, i) => (
          <span key={i}>
            {claim.text}
            {claim.citations.map((n) => {
              const citation = byNumber.get(n);
              return (
                <button
                  key={n}
                  type="button"
                  aria-label={
                    citation
                      ? `Source ${n}: ${citation.documentTitle}, page ${citation.page}`
                      : undefined
                  }
                  onClick={() => onCite?.(answer.citations, n)}
                  className={cn(
                    citationChip,
                    "mx-0.5 -translate-y-px align-middle outline-none hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  {n}
                </button>
              );
            })}{" "}
          </span>
        ))}
      </p>
      {unavailable.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Not checked: {unavailable.map((d) => `${d.title} (${NOT_CHECKED[d.status]})`).join(", ")}
        </p>
      )}
    </div>
  );
}

function Stages({ stages }: { stages: ChatStatusEvent[] }) {
  return (
    <ul className="space-y-1">
      {stages.length === 0 && <Stage done={false} message="Sending your question" />}
      {stages.map((s, i) => (
        <Stage key={s.stage} done={i < stages.length - 1} message={s.message} />
      ))}
    </ul>
  );
}

function Stage({ done, message }: { done: boolean; message: string }) {
  return (
    <li className="flex items-center gap-2 text-muted-foreground">
      {done ? (
        <Check aria-hidden className="size-3.5" />
      ) : (
        <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
      )}
      {message}
    </li>
  );
}

/** Only verified answers go back as history. An abstention or an error has nothing to rewrite from. */
function historyTurn({ question, answer }: Turn): HistoryTurn[] {
  if (answer?.status !== "answered") return [];
  return [{ question, answer: answer.claims.map((c) => c.text).join(" ") }];
}
