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
import gsap from "gsap";
import {
  ArrowUp,
  Check,
  Copy,
  Info,
  LoaderCircle,
  Plus,
  Square,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api-response";
import { askQuestion } from "@/lib/chat";
import { DOCUMENTS_KEY, isOutdated, useDocuments } from "@/lib/documents";
import { citationChip } from "@/components/workspace/sources-panel";
import { DropZone, FileButton, useUpload, type OnNotice } from "@/components/workspace/library";
import { enter, useMotion } from "@/lib/motion";

type Turn = {
  id: number;
  question: string;
  stages: ChatStatusEvent[];
  answer: ChatAnswer | null;
  error: string | null;
  stopped: boolean;
};

type Answered = Extract<ChatAnswer, { status: "answered" }>;

const NOT_CHECKED: Record<UnavailableDocument["status"], string> = {
  processing: "still processing",
  updating: "still updating",
  failed: "failed to process",
  update_failed: "update failed",
};

const EXAMPLES = [
  "Summarise the main points of my documents",
  "What deadlines or dates are mentioned?",
  "What does it say about costs or fees?",
];

type OnCite = (citations: Citation[], n: number) => void;

export function Chat({
  onCite,
  email,
  onNotice,
}: {
  onCite?: OnCite;
  email: string;
  onNotice: OnNotice;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const request = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  // Follow new content only while the reader is at the bottom; scrolling up stops it.
  const pinned = useRef(true);
  const nextId = useRef(0);
  const queryClient = useQueryClient();
  const { data: documents } = useDocuments();

  const last = turns.at(-1);
  const running = !!last && !last.answer && !last.error && !last.stopped;

  // Leaving the workspace stops the answer, and the work behind it on the server.
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (pinned.current) end.current?.scrollIntoView({ block: "end" });
  }, [turns]);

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
    pinned.current = true;
    setTurns((all) => [
      ...all,
      { id, question, stages: [], answer: null, error: null, stopped: false },
    ]);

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

  function stop() {
    if (!last || !running) return;
    request.current?.abort();
    update(last.id, () => ({ stopped: true }));
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const question = draft.trim();
    if (!question || running) return;
    setDraft("");
    void ask(question);
  }

  const composer = (
    <Composer
      draft={draft}
      onDraft={setDraft}
      onSubmit={submit}
      onStop={stop}
      running={running}
      onNotice={onNotice}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p aria-live="polite" className="sr-only">
        {last &&
          (last.error ??
            (last.answer
              ? "Answer ready."
              : last.stopped
                ? "Stopped."
                : last.stages.at(-1)?.message))}
      </p>
      {turns.length === 0 ? (
        <Welcome
          email={email}
          documents={documents?.length}
          onAsk={(question) => void ask(question)}
          onNotice={onNotice}
          composer={composer}
        />
      ) : (
        <>
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            onScroll={(event) => {
              const el = event.currentTarget;
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            <div className="mx-auto max-w-[760px] space-y-10 px-4 py-8">
              {turns.map((turn) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  outdated={outdated(turn)}
                  running={running}
                  onAsk={(question) => void ask(question)}
                  onCite={onCite}
                />
              ))}
              <div ref={end} />
            </div>
          </div>
          <div className="relative isolate mx-auto w-full max-w-[760px] px-4 pb-4">
            <Glow className="inset-x-10 -top-6 bottom-6" />
            {composer}
          </div>
        </>
      )}
    </div>
  );
}

/** The soft ambient glow behind the composer. */
function Glow({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute -z-10 rounded-full bg-glow blur-[90px]",
        className,
      )}
    />
  );
}

function Welcome({
  email,
  documents,
  onAsk,
  onNotice,
  composer,
}: {
  email: string;
  documents: number | undefined;
  onAsk: (question: string) => void;
  onNotice: OnNotice;
  composer: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const name = email.split("@")[0];
  const empty = documents === 0;

  useMotion(
    (reduce) => {
      if (documents === undefined) return;
      enter("[data-greet]", reduce);
      enter("[data-chip]", reduce, { delay: 0.15 }, 8);
    },
    { scope: root, dependencies: [documents === undefined, empty] },
  );

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center gap-8 px-4 py-10">
        {documents !== undefined && (
          <div data-greet className="space-y-2 text-center">
            <h2 className="font-serif text-4xl leading-none font-normal tracking-[-0.02em] sm:text-5xl">
              Hi, {name}
            </h2>
            <p className="text-base text-muted-foreground">
              {empty
                ? "Upload a PDF to begin. Every answer cites its source."
                : "Ask anything about your documents. Every answer cites its source."}
            </p>
          </div>
        )}
        {empty && (
          <div data-greet>
            <DropZone onNotice={onNotice} />
          </div>
        )}
        <div className="relative isolate">
          <Glow className="inset-x-6 -inset-y-6" />
          {composer}
        </div>
        {!!documents && (
          <ul className="flex flex-wrap justify-center gap-2">
            {EXAMPLES.map((example) => (
              <li key={example} data-chip>
                <Button
                  variant="outline"
                  className="h-auto rounded-full bg-card/70 px-4 py-2 text-left font-normal whitespace-normal text-foreground"
                  onClick={() => onAsk(example)}
                >
                  {example}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** One pill composer for both the empty and the chat states. */
function Composer({
  draft,
  onDraft,
  onSubmit,
  onStop,
  running,
  onNotice,
}: {
  draft: string;
  onDraft: (draft: string) => void;
  onSubmit: (event?: FormEvent) => void;
  onStop: () => void;
  running: boolean;
  onNotice: OnNotice;
}) {
  const upload = useUpload(onNotice);

  return (
    <form onSubmit={onSubmit} className="space-y-2">
      <div className="flex items-end gap-1 rounded-[28px] bg-card p-2 shadow-soft ring-1 ring-border transition-shadow focus-within:ring-2 focus-within:ring-ring/60">
        <FileButton
          type="button"
          variant="ghost"
          size="icon"
          className="size-10 shrink-0 rounded-full"
          aria-label="Upload a PDF"
          onNotice={onNotice}
          onFile={upload.uploadFile}
          disabled={upload.disabled}
        >
          {upload.pending ? <LoaderCircle className="animate-spin" /> : <Plus />}
        </FileButton>
        <Textarea
          aria-label="Question"
          placeholder="Ask about your documents"
          rows={1}
          maxLength={MAX_QUESTION_CHARS}
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) onSubmit(e);
          }}
          className="max-h-48 min-h-10 resize-none border-0 bg-transparent px-1 py-2.5 text-base shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        {running ? (
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="size-10 shrink-0 rounded-full"
            aria-label="Stop"
            onClick={onStop}
          >
            <Square className="size-3.5 fill-current" />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon"
            className="size-10 shrink-0 rounded-full"
            aria-label="Ask"
            disabled={!draft.trim()}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
      <p className="text-center text-xs text-muted-foreground">
        Chats aren’t saved. Shift+Enter adds a line.
      </p>
    </form>
  );
}

function TurnView({
  turn,
  outdated,
  running,
  onAsk,
  onCite,
}: {
  turn: Turn;
  outdated: boolean;
  running: boolean;
  onAsk: (question: string) => void;
  onCite?: OnCite;
}) {
  const question = useRef<HTMLDivElement>(null);
  useMotion((reduce) => void enter(question.current, reduce, {}, 8), { scope: question });

  return (
    <section aria-label={turn.question} className="space-y-4">
      <div ref={question} className="flex justify-end">
        <p className="max-w-[85%] rounded-2xl bg-muted px-4 py-2.5 whitespace-pre-wrap">
          {turn.question}
        </p>
      </div>
      {turn.answer?.status === "answered" && (
        <Answer answer={turn.answer} outdated={outdated} onCite={onCite} />
      )}
      {turn.answer?.status === "insufficient_evidence" && (
        <p className="flex gap-2.5 rounded-2xl bg-muted/60 px-4 py-3">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          {turn.answer.message}
        </p>
      )}
      {(turn.error || turn.stopped || outdated) && (
        <div className="flex flex-wrap items-center gap-2">
          {turn.error ? (
            <p className="flex items-center gap-1.5 text-destructive">
              <TriangleAlert aria-hidden className="size-4 shrink-0" />
              {turn.error}
            </p>
          ) : turn.stopped && !turn.answer ? (
            <p className="text-muted-foreground">Stopped.</p>
          ) : (
            <p className="text-xs text-warning">
              The documents behind this answer have changed since.
            </p>
          )}
          <Button
            variant="outline"
            size="xs"
            className="rounded-full"
            disabled={running}
            onClick={() => onAsk(turn.question)}
          >
            Ask again
          </Button>
        </div>
      )}
      {!turn.answer && !turn.error && !turn.stopped && <Stages stages={turn.stages} />}
    </section>
  );
}

function Answer({
  answer,
  outdated,
  onCite,
}: {
  answer: Answered;
  outdated: boolean;
  onCite?: OnCite;
}) {
  const root = useRef<HTMLDivElement>(null);
  const byNumber = new Map(answer.citations.map((c) => [c.n, c]));
  const unavailable = answer.unavailableDocuments ?? [];

  // The text arrives at once; the chips pop in just after it.
  useMotion(
    (reduce) => {
      enter(root.current, reduce, {}, 8);
      const chips = root.current?.querySelectorAll("[data-chip]");
      if (!chips?.length || reduce) return;
      gsap.fromTo(
        chips,
        { scale: 0.6, opacity: 0 },
        {
          scale: 1,
          opacity: 1,
          duration: 0.3,
          ease: "expo.out",
          stagger: 0.04,
          delay: 0.15,
          clearProps: "transform",
        },
      );
    },
    { scope: root },
  );

  return (
    <div
      ref={root}
      className={cn("space-y-3 text-[15px] leading-7", outdated && "text-muted-foreground")}
    >
      <p>
        {answer.claims.map((claim, i) => (
          <span key={i}>
            {claim.text}
            {claim.citations.map((n) => {
              const citation = byNumber.get(n);
              return (
                <button
                  key={n}
                  type="button"
                  data-chip
                  aria-label={
                    citation
                      ? `Source ${n}: ${citation.documentTitle}, page ${citation.page}`
                      : undefined
                  }
                  onClick={() => onCite?.(answer.citations, n)}
                  className={cn(
                    citationChip,
                    "mx-0.5 -translate-y-px align-middle outline-none hover:ring-1 hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-ring",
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
      <CopyButton text={answer.claims.map((c) => c.text).join(" ")} />
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1500);
  }

  return (
    <Button
      variant="ghost"
      size="xs"
      className="-ml-2 gap-1 rounded-full text-muted-foreground"
      onClick={() => void copy()}
    >
      {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      {{ idle: "Copy", copied: "Copied", failed: "Couldn’t copy" }[state]}
    </Button>
  );
}

/** One quiet line: the current stage, with four dots for how far along it is. */
function Stages({ stages }: { stages: ChatStatusEvent[] }) {
  const current = stages.at(-1)?.message ?? "Sending your question";
  return (
    <p className="flex items-center gap-2 text-muted-foreground">
      <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
      {current}
      <span aria-hidden className="ml-1 flex gap-1">
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={cn(
              "size-1 rounded-full bg-border transition-colors",
              i < stages.length && "bg-foreground/70",
            )}
          />
        ))}
      </span>
    </p>
  );
}

/** Only verified answers go back as history. An abstention or an error has nothing to rewrite from. */
function historyTurn({ question, answer }: Turn): HistoryTurn[] {
  if (answer?.status !== "answered") return [];
  return [{ question, answer: answer.claims.map((c) => c.text).join(" ") }];
}
