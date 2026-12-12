"use client";

import {
  BadgeCheck,
  FileCheck2,
  LockKeyhole,
  MessageSquareText,
  Scale,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { ApiStatus } from "@/components/api-status";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { enter, useMotion } from "@/lib/motion";

const REPO = "https://github.com/xcyberpunkx0/axiom";

const STEPS = [
  {
    icon: Upload,
    title: "Upload a PDF",
    text: "Up to 20 MB and 100 pages. Scanned pages are transcribed.",
  },
  {
    icon: MessageSquareText,
    title: "Ask in plain language",
    text: "Follow-up questions work too; each one is answered from your documents.",
  },
  {
    icon: FileCheck2,
    title: "Check every claim against its page",
    text: "Open the cited passage, or the original page, in one click.",
  },
];

const POINTS = [
  {
    icon: BadgeCheck,
    title: "Verified citations",
    text: "Each claim is checked against the stored page before you see it.",
  },
  {
    icon: Scale,
    title: "Refuses to guess",
    text: "If your documents don’t say, Axiom tells you instead of inventing an answer.",
  },
  {
    icon: LockKeyhole,
    title: "Private by design",
    text: "Your documents, and everything derived from them, are visible to your account only.",
  },
];

export default function HomePage() {
  const page = useRef<HTMLDivElement>(null);
  useMotion(
    (reduce) => {
      enter("[data-enter=hero]", reduce);
      enter("[data-enter=preview]", reduce, { delay: 0.12 }, 24);
      enter("[data-enter=card]", reduce, { delay: 0.25 });
    },
    { scope: page },
  );

  return (
    <div ref={page} className="relative flex min-h-dvh flex-col overflow-x-clip">
      <div
        aria-hidden
        className="dot-grid pointer-events-none absolute inset-x-0 top-0 h-[900px]"
      />
      <header className="relative mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-5">
        <Link
          href="/"
          aria-label="Axiom home"
          className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Logo />
        </Link>
        <nav className="flex items-center gap-1">
          <Button asChild variant="ghost" className="rounded-full">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild className="rounded-full px-4">
            <Link href="/signup">Get started</Link>
          </Button>
        </nav>
      </header>

      <main className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col gap-24 px-6 pt-12 pb-20 sm:pt-20">
        <section className="flex flex-col items-center">
          <div data-enter="hero" className="relative flex flex-col items-center gap-6 text-center">
            <div
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-1/2 -z-10 h-64 w-[min(42rem,90vw)] -translate-1/2 rounded-full bg-glow blur-[90px]"
            />
            <h1 className="font-serif text-6xl leading-none font-normal tracking-[-0.02em] text-balance sm:text-8xl">
              Answers you can prove.
            </h1>
            <p className="max-w-xl text-lg text-pretty text-muted-foreground">
              Ask questions about your PDFs. Every answer links to the page and passage it comes
              from, or Axiom says your documents don’t cover it.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Button asChild size="lg" className="h-11 rounded-full px-6 text-base">
                <Link href="/signup">Create an account</Link>
              </Button>
              <Button
                asChild
                size="lg"
                variant="ghost"
                className="h-11 rounded-full px-6 text-base"
              >
                <Link href="/login">Sign in</Link>
              </Button>
            </div>
          </div>

          <div data-enter="preview" className="mt-16 w-full max-w-2xl [perspective:1400px]">
            <Preview />
          </div>

          <p className="mt-10 text-center text-sm text-muted-foreground">
            <a
              href={`${REPO}/blob/main/docs/evaluation.md`}
              className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="font-medium text-foreground tabular-nums">14/14</span> eval cases
              passed · <span className="font-medium text-foreground tabular-nums">0</span> false
              refusals · every quote verified against the source
            </a>
          </p>
        </section>

        <section aria-labelledby="how" className="space-y-8">
          <h2 id="how" className="text-center text-2xl font-semibold tracking-tight">
            How it works
          </h2>
          <ol className="grid gap-8 sm:grid-cols-3">
            {STEPS.map(({ icon: Icon, title, text }, i) => (
              <li key={title} data-enter="card" className="space-y-2">
                <div className="flex items-center gap-3">
                  <span className="grid size-9 place-items-center rounded-full bg-muted text-foreground">
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">Step {i + 1}</span>
                </div>
                <h3 className="font-medium">{title}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <ul className="grid gap-4 sm:grid-cols-3">
          {POINTS.map(({ icon: Icon, title, text }) => (
            <li
              key={title}
              data-enter="card"
              className="space-y-2 rounded-2xl border bg-card/60 p-5 transition-shadow duration-200 hover:shadow-[0_0_0_1px_var(--input),0_10px_40px_var(--glow)]"
            >
              <Icon aria-hidden className="size-5 text-foreground" />
              <h2 className="font-medium">{title}</h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
            </li>
          ))}
        </ul>
      </main>

      <footer className="relative mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 px-6 pb-8 text-sm text-muted-foreground">
        <ApiStatus />
        <div className="flex items-center gap-4">
          <a
            href={REPO}
            className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            GitHub
          </a>
          <span>Answers you can prove.</span>
        </div>
      </footer>
    </div>
  );
}

/** A static picture of one answered question. Illustrative, so screen readers get one line. */
function Preview() {
  return (
    <figure
      role="img"
      aria-label="Example: a question about annual leave, answered with a numbered citation to page 4 of a leave policy."
      className="origin-top space-y-5 rounded-2xl bg-card p-5 text-left shadow-soft ring-1 ring-border [transform:rotateX(8deg)] sm:p-7"
    >
      <div aria-hidden className="space-y-5">
        <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-4 py-2.5">
          How many days of annual leave do I get?
        </p>
        <p className="leading-relaxed">
          Employees get 22 days of annual leave.{" "}
          <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-primary/8 px-1.5 align-[1px] text-xs font-medium text-primary tabular-nums">
            1
          </span>
        </p>
        <div className="space-y-2 rounded-xl bg-background p-4 ring-1 ring-border">
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Leave Policy</span> · v2 · page 4
          </p>
          <blockquote className="border-l-2 border-primary py-1 pl-3 text-sm leading-relaxed">
            <mark className="verified">
              Full-time employees are entitled to 22 working days of paid annual leave per calendar
              year.
            </mark>
          </blockquote>
        </div>
      </div>
    </figure>
  );
}
