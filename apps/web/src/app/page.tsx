"use client";

import Image from "next/image";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { ApiStatus } from "@/components/api-status";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-menu";
import { enter, useMotion } from "@/lib/motion";

const REPO = "https://github.com/xcyberpunkx0/axiom";
const file = (path: string) => `${REPO}/blob/main/${path}`;

// From the `pnpm eval` run at the production relevance floor (0.40, 2026-12-12); see docs/evaluation.md.
const PROOF = [
  "14/14 eval cases",
  "Answers cite the right page 10/10",
  "Says ‘not found’ when it should 4/4",
  "0 false refusals",
];

const SCREENSHOT_ALT =
  "The Axiom workspace: an answer about annual leave with numbered citations, and the cited passages highlighted in the sources panel.";

/** The brief's six user needs, what Axiom does about each, and where that is proven. */
const NEEDS = [
  {
    quote: "A wrong answer is worse than no answer, and I need to see where each answer came from.",
    answer:
      "Every claim cites a page. Each quote is checked against the stored text; an unsupported answer is regenerated once, then refused.",
    proof: "apps/api/src/services/citation-validator.test.ts",
  },
  {
    quote: "My documents are private.",
    answer:
      "Identity comes only from a verified token, and every read runs under row-level security scoped to your account.",
    proof: "supabase/tests/tests.sql",
  },
  {
    quote: "I often upload a newer version.",
    answer:
      "A document is left out of search while its new version processes, and an answer citing a replaced version is discarded.",
    proof: "apps/api/src/services/chat-service.test.ts",
  },
  {
    quote: "Long PDFs full of tables.",
    answer:
      "Text is read page by page, scanned pages are transcribed, and tables are never split mid-row.",
    proof: "apps/api/src/services/chunker.test.ts",
  },
  {
    quote: "Half my documents were written by other people.",
    answer:
      "Document text goes into labelled source blocks and is treated as data, never as instructions. The model has no tools.",
    proof: "apps/api/src/services/prompt-builder.test.ts",
  },
  {
    quote: "When I delete something, I expect it to be gone.",
    answer:
      "One transaction removes the document, its versions and passages, and queues the file for deletion. Answers that cited it are greyed out.",
    proof: "apps/api/src/services/document-service.test.ts",
  },
];

export default function Home() {
  const root = useRef<HTMLDivElement>(null);
  useMotion((reduce) => void enter("[data-enter]", reduce, {}, 8), { scope: root });

  return (
    <div ref={root} className="relative isolate min-h-dvh overflow-x-clip">
      <div aria-hidden className="gradient-glow absolute -top-48 -right-48 -z-10 size-[30rem]" />

      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-6 py-5">
        <Link
          href="/"
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Logo />
        </Link>
        <nav className="flex items-center gap-1">
          <Button asChild variant="ghost" className="hidden sm:inline-flex">
            <a href="#how-it-works">How it works</a>
          </Button>
          <Button asChild variant="ghost" className="hidden sm:inline-flex">
            <a href={REPO}>GitHub</a>
          </Button>
          <ThemeToggle />
          <Button asChild variant="outline" className="h-10 px-5">
            <Link href="/login">Sign in</Link>
          </Button>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-6 pt-8 pb-20 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:pt-16">
          <div className="space-y-6">
            <h1 data-enter className="text-4xl leading-[1.1] text-balance sm:text-5xl">
              Ask your documents. Every answer{" "}
              <span className="gradient-text">cites its page.</span>
            </h1>
            <p data-enter className="max-w-md text-muted-foreground">
              Upload your PDFs and ask in plain language. Each claim links to the passage it came
              from, and when your documents don’t say, Axiom tells you.
            </p>
            <div data-enter className="flex flex-wrap gap-3">
              <Button asChild size="cta">
                <Link href="/signup">
                  Start asking
                  <ArrowRight aria-hidden />
                </Link>
              </Button>
              <Button asChild variant="outline" size="cta">
                <a href="#how-it-works">How it works</a>
              </Button>
            </div>
            <div data-enter className="space-y-3">
              <ul aria-label="Evaluation results" className="flex flex-wrap gap-2">
                {PROOF.map((stat) => (
                  <li
                    key={stat}
                    className="rounded-full bg-surface px-3 py-1.5 text-[13px] text-muted-foreground tabular-nums"
                  >
                    {stat}
                  </li>
                ))}
              </ul>
              <a
                href={file("docs/evaluation.md")}
                className="inline-block text-sm text-primary underline-offset-4 hover:underline"
              >
                How we measured <span aria-hidden>→</span>
              </a>
            </div>
          </div>

          <figure data-enter className="overflow-hidden rounded-2xl border bg-card">
            <Image
              src="/workspace-light.png"
              alt={SCREENSHOT_ALT}
              width={1440}
              height={900}
              priority
              className="block h-auto w-full dark:hidden"
            />
            <Image
              src="/workspace-dark.png"
              alt={SCREENSHOT_ALT}
              width={1440}
              height={900}
              className="hidden h-auto w-full dark:block"
            />
          </figure>
        </section>

        <section id="how-it-works" className="mx-auto w-full max-w-6xl scroll-mt-8 px-6 pb-24">
          <h2 className="mb-6 text-2xl">How it works</h2>
          <ul className="divide-y border-y">
            {NEEDS.map((need) => (
              <li
                key={need.quote}
                className="grid gap-x-8 gap-y-2 py-5 md:grid-cols-[minmax(0,4fr)_minmax(0,6fr)_minmax(0,3fr)]"
              >
                <p className="font-medium">“{need.quote}”</p>
                <p className="text-muted-foreground">{need.answer}</p>
                <a
                  href={file(need.proof)}
                  className="self-start text-[13px] break-all text-primary underline-offset-4 hover:underline"
                >
                  {need.proof.split("/").pop()} <span aria-hidden>↗</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-sm text-muted-foreground">
          <ApiStatus />
          <a href={REPO} className="hover:text-foreground">
            Source on GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}
