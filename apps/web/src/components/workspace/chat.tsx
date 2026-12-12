"use client";

import {
  MAX_QUESTION_CHARS,
  type ChatAnswer,
  type ChatStatusEvent,
  type Citation,
  type DocumentDto,
  type HistoryTurn,
  type UnavailableDocument,
} from "@axiom/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import {
  ArrowUp,
  Check,
  CircleCheck,
  Copy,
  FileText,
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
import { citationMark } from "@/components/workspace/sources-panel";
import { DropZone, FileButton, useUpload, type OnNotice } from "@/components/workspace/library";
import { Flip, SplitText, enter, gsap, reducedMotion, useMotion } from "@/lib/motion";
import { useGSAP } from "@gsap/react";

type Turn = {
  id: number;
  question: string;
  stages: ChatStatusEvent[];
  answer: ChatAnswer | null;
  error: string | null;
  stopped: boolean;
  // Arrived in this session and not yet shown: only such an answer plays its reveal.
  live: boolean;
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

const PROMPTS = [
  (title: string) => `Summarise “${title}”`,
  (title: string) => `What dates or deadlines are in “${title}”?`,
  (title: string) => `What does “${title}” say about costs or fees?`,
];

/** Three questions about the reader's own ready documents, or generic ones before any is ready. */
function suggestions(documents: DocumentDto[] | undefined): string[] {
  const titles = (documents ?? [])
    .filter((d) => d.status === "ready")
    .map((d) => d.title.replace(/\.pdf$/i, ""));
  if (titles.length === 0) return EXAMPLES;
  return PROMPTS.map((prompt, i) => prompt(titles[i % titles.length] ?? ""));
}

type OnCite = (citations: Citation[], n: number) => void;
export type Waiting = "no" | "first" | "later";

export function Chat({
  onCite,
  firstName,
  onNotice,
  onWaitingChange,
}: {
  onCite?: OnCite;
  firstName: string;
  onNotice: OnNotice;
  /** Told when an answer starts and stops pending: aria-busy, and the glow for a chat's first question. */
  onWaitingChange?: (waiting: Waiting) => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const request = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  // Follow new content only while the reader is at the bottom; scrolling up stops it.
  const pinned = useRef(true);
  const nextId = useRef(0);
  const queryClient = useQueryClient();
  const { data: documents, isPending } = useDocuments();
  const root = useRef<HTMLDivElement>(null);
  // Where the composer sat in the empty state, so it can glide from there to its dock.
  const flip = useRef<Flip.FlipState | null>(null);
  const leaving = useRef(false);

  const last = turns.at(-1);
  const running = !!last && !last.answer && !last.error && !last.stopped;
  const waiting: Waiting = !running ? "no" : turns.length === 1 ? "first" : "later";
  // Cleared on unmount too: a new chat replaces this one and aria-busy must not stay on.
  useEffect(() => {
    onWaitingChange?.(waiting);
    return () => onWaitingChange?.("no");
  }, [waiting, onWaitingChange]);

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
      { id, question, stages: [], answer: null, error: null, stopped: false, live: false },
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
      update(id, () => ({ answer, live: true }));
    } catch (err) {
      if (!controller.signal.aborted) update(id, () => ({ error: errorMessage(err) }));
    }
  }

  // The first question: the welcome fades up and out, then the thread takes its place.
  function start(question: string) {
    if (turns.length > 0) return void ask(question);
    if (leaving.current) return;
    leaving.current = true;
    const reduce = reducedMotion();
    const welcome = root.current?.querySelectorAll("[data-welcome]") ?? [];
    const go = () => {
      if (!reduce) flip.current = Flip.getState("[data-flip-id='composer']");
      void ask(question);
    };
    if (welcome.length === 0) return go();
    gsap.to(welcome, {
      opacity: 0,
      y: reduce ? 0 : -12,
      duration: reduce ? 0.15 : 0.2,
      ease: "power3.out",
      onComplete: go,
    });
  }

  useGSAP(
    () => {
      const state = flip.current;
      if (!state) return;
      flip.current = null;
      Flip.from(state, {
        targets: "[data-flip-id='composer']",
        duration: 0.45,
        ease: "power3.out",
      });
    },
    { dependencies: [turns.length > 0], scope: root },
  );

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
    start(question);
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
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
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
          firstName={firstName}
          ready={!isPending}
          documents={documents}
          onAsk={start}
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
                  onRevealed={() => update(turn.id, () => ({ live: false }))}
                />
              ))}
              <div ref={end} />
            </div>
          </div>
          <div className="mx-auto w-full max-w-[760px] px-4 pb-4">{composer}</div>
        </>
      )}
    </div>
  );
}

function Welcome({
  firstName,
  ready,
  documents,
  onAsk,
  onNotice,
  composer,
}: {
  firstName: string;
  ready: boolean;
  documents: DocumentDto[] | undefined;
  onAsk: (question: string) => void;
  onNotice: OnNotice;
  composer: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const name = firstName;
  const count = documents?.length;
  const empty = count === 0;

  // Glow, then the greeting letter by letter, then the composer, then the suggestions.
  useMotion(
    (reduce) => {
      if (!ready) return;
      const rise = (y: number) => ({ opacity: 0, y: reduce ? 0 : y });
      const shown = { opacity: 1, y: 0, clearProps: "transform" };
      const tl = gsap.timeline({
        defaults: { duration: reduce ? 0.15 : 0.4, ease: reduce ? "none" : "power3.out" },
      });
      tl.fromTo("[data-glow]", { opacity: 0 }, { opacity: 1, duration: reduce ? 0.15 : 0.6 }, 0);
      if (reduce) tl.fromTo("[data-word]", rise(0), shown, 0);
      else tl.add(greeting(root.current), 0).fromTo("p[data-word]", rise(8), shown, 0.2);
      tl.fromTo("[data-rise]", rise(8), shown, reduce ? 0 : ">-0.28").fromTo(
        "[data-row]",
        rise(8),
        { ...shown, stagger: reduce ? 0 : 0.05 },
        reduce ? 0 : "<0.1",
      );
    },
    { scope: root, dependencies: [ready, empty] },
  );

  return (
    <div ref={root} className="relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        aria-hidden
        data-welcome
        data-glow
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      >
        <div className="backdrop-glow absolute top-1/2 left-1/2 h-[420px] w-[min(820px,110%)] -translate-x-1/2 -translate-y-1/2" />
      </div>
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center gap-8 px-4 py-10">
        {ready && (
          <div data-welcome className="space-y-3 text-center">
            <h2 className="text-4xl tracking-tight sm:text-5xl">
              <span data-word className="inline-block">
                {name ? "Hi," : "Hi there"}
              </span>
              {name && (
                <>
                  {" "}
                  <span data-word className="gradient-text inline-block pb-1">
                    {name}
                  </span>
                </>
              )}
            </h2>
            <p data-word className="text-base text-muted-foreground sm:text-lg">
              {empty
                ? "Upload a PDF to begin. Every answer cites its source."
                : "What do you want to find in your documents?"}
            </p>
          </div>
        )}
        {empty && (
          <div data-welcome data-rise>
            <DropZone onNotice={onNotice} />
          </div>
        )}
        <div data-rise className={cn(!ready && "invisible")}>
          {composer}
        </div>
        {!!count && (
          <ul data-welcome aria-label="Suggested questions" className="-mt-4 flex flex-col gap-0.5">
            {suggestions(documents).map((question) => (
              <li key={question} data-row>
                <button
                  type="button"
                  onClick={() => onAsk(question)}
                  className="flex w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-[15px] transition-colors duration-150 outline-none hover:bg-fill focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  {question}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** One composer for both the empty and the chat states. */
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
  const [multiline, setMultiline] = useState(false);

  return (
    <form data-flip-id="composer" onSubmit={onSubmit} className="space-y-2">
      <div
        data-multiline={multiline && !!draft}
        className="composer flex min-h-14 items-end gap-1 p-2"
      >
        <FileButton
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0"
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
          onChange={(e) => {
            onDraft(e.target.value);
            // Reading scrollHeight here measures the new text; more than one line rounds less.
            setMultiline(e.target.scrollHeight > 48);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) onSubmit(e);
          }}
          className="max-h-48 min-h-10 resize-none rounded-none border-0 bg-transparent px-1.5 py-2 text-base shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent"
        />
        {running ? (
          <Button type="button" size="icon" className="shrink-0" aria-label="Stop" onClick={onStop}>
            <Square className="size-3.5 fill-current" />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon"
            className="nudge-up shrink-0"
            aria-label="Ask"
            disabled={!draft.trim()}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
      <p className="text-center text-[13px] text-muted-foreground">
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
  onRevealed,
}: {
  turn: Turn;
  outdated: boolean;
  running: boolean;
  onAsk: (question: string) => void;
  onCite?: OnCite;
  onRevealed: () => void;
}) {
  const question = useRef<HTMLDivElement>(null);
  useMotion((reduce) => void enter(question.current, reduce, {}, 8), { scope: question });
  const pending = !turn.answer && !turn.error && !turn.stopped;

  return (
    <section aria-label={turn.question} className="space-y-4">
      <div ref={question}>
        <p className="rounded-3xl bg-surface px-4 py-2.5 whitespace-pre-wrap">{turn.question}</p>
      </div>
      {turn.answer?.status === "answered" && (
        <Answer
          answer={turn.answer}
          outdated={outdated}
          onCite={onCite}
          live={turn.live}
          onRevealed={onRevealed}
        />
      )}
      {turn.answer?.status === "insufficient_evidence" && (
        <p className="flex gap-2.5 border-l-2 border-border py-1 pl-3">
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
            disabled={running}
            onClick={() => onAsk(turn.question)}
          >
            Ask again
          </Button>
        </div>
      )}
      {pending && <Stages stages={turn.stages} />}
    </section>
  );
}

/** Words that get the reveal; any after these simply appear. */
const REVEAL_WORDS = 150;

function Answer({
  answer,
  outdated,
  onCite,
  live,
  onRevealed,
}: {
  answer: Answered;
  outdated: boolean;
  onCite?: OnCite;
  live: boolean;
  onRevealed: () => void;
}) {
  const byNumber = new Map(answer.citations.map((c) => [c.n, c]));
  const unavailable = answer.unavailableDocuments ?? [];

  // Decided once on mount: an answer seen before (a remount, a new chat) renders as it is.
  const [reveal] = useState(() => live && !reducedMotion());
  useEffect(() => {
    if (live) onRevealed();
  }, [live, onRevealed]);

  // The verified answer settles in word by word, then its citation marks pop in turn.
  // React renders the spans, so a re-render mid-reveal changes nothing.
  const total = answer.claims.reduce(
    (sum, c) => sum + c.text.split(/\s+/).filter(Boolean).length,
    0,
  );
  const animated = Math.min(total, REVEAL_WORDS);
  const step = Math.min(0.012, 0.4 / Math.max(animated - 1, 1));
  const chipsFrom = (animated - 1) * step + 0.3;
  let word = 0;
  let chip = 0;
  const words = (text: string) =>
    text.split(/(\s+)/).map((part, j) => {
      // Spaces stay plain text between the spans, so wrapping and copying are untouched.
      if (!reveal || !part.trim() || word >= REVEAL_WORDS) return part;
      return (
        <span
          key={j}
          className="word-in"
          style={{ animationDelay: `${(word++ * step).toFixed(3)}s` }}
        >
          {part}
        </span>
      );
    });

  return (
    <div className={cn("space-y-3 text-[15px] leading-7", outdated && "text-muted-foreground")}>
      <p>
        {answer.claims.map((claim, i) => (
          <span key={i}>
            {words(claim.text)}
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
                  className={cn(citationMark, reveal && "chip-pop")}
                  style={
                    reveal
                      ? { animationDelay: `${(chipsFrom + chip++ * 0.04).toFixed(3)}s` }
                      : undefined
                  }
                >
                  <sup>{n}</sup>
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
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onCite?.(answer.citations, 1)}
          className="inline-flex h-7 items-center gap-1.5 rounded-full bg-surface pr-3 pl-2 text-[13px] text-muted-foreground tabular-nums transition-colors duration-150 outline-none hover:bg-fill hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <CircleCheck aria-hidden className="size-4 text-primary" />
          Verified · {answer.citations.length}{" "}
          {answer.citations.length === 1 ? "source" : "sources"}
        </button>
        <CopyButton text={answer.claims.map((c) => c.text).join(" ")} />
      </div>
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

  const label = { idle: "Copy", copied: "Copied", failed: "Couldn’t copy" }[state];
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      className="relative text-muted-foreground"
      onClick={() => void copy()}
    >
      {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span
        aria-hidden
        className="pointer-events-none absolute top-full left-1/2 z-10 mt-1.5 -translate-x-1/2 rounded-full bg-cta px-2.5 py-1 text-xs text-cta-foreground opacity-0 transition-opacity duration-150 group-hover/button:opacity-100 group-focus-visible/button:opacity-100"
      >
        {label}
      </span>
    </Button>
  );
}

/** One quiet line: the current stage, with four dots for how far along it is. */
function Stages({ stages }: { stages: ChatStatusEvent[] }) {
  const current = stages.at(-1)?.message ?? "Sending your question";
  return (
    <p className="text-muted-foreground">
      <span key={current} className="animate-in duration-200 fade-in">
        <span className="shimmer-text">{current}</span>
      </span>
    </p>
  );
}

/** Only verified answers go back as history. An abstention or an error has nothing to rewrite from. */
function historyTurn({ question, answer }: Turn): HistoryTurn[] {
  if (answer?.status !== "answered") return [];
  return [{ question, answer: answer.claims.map((c) => c.text).join(" ") }];
}

/**
 * The greeting rises letter by letter from behind a mask. Each letter of the name carries its own
 * slice of the gradient (a transformed letter would drop out of its parent's text clip); the split
 * is reverted once the letters land, handing back the original markup.
 */
function greeting(root: HTMLElement | null) {
  const words = root?.querySelectorAll<HTMLElement>("h2 [data-word]") ?? [];
  const name = root?.querySelector<HTMLElement>("h2 .gradient-text");
  const split = SplitText.create(words, { type: "chars", mask: "chars" });
  if (name) {
    const box = name.getBoundingClientRect();
    for (const char of split.chars as HTMLElement[]) {
      if (!name.contains(char)) continue;
      gsap.set(char, {
        backgroundImage: "var(--gradient-text)",
        backgroundSize: `${box.width}px 100%`,
        backgroundPosition: `${box.left - char.getBoundingClientRect().left}px 0`,
        backgroundClip: "text",
        webkitBackgroundClip: "text",
        color: "transparent",
      });
    }
  }
  gsap.set(words, { opacity: 1 });
  return gsap.from(split.chars, {
    yPercent: 100,
    duration: 0.7,
    ease: "expo.out",
    stagger: 0.02,
    onComplete: () => split.revert(),
  });
}
