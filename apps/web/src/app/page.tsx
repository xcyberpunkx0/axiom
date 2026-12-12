"use client";

import { BadgeCheck, LockKeyhole, Scale } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { ApiStatus } from "@/components/api-status";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { fadeUp, useMotion } from "@/lib/motion";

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
    () => {
      fadeUp("[data-enter=hero]", { duration: 0.4 });
      fadeUp("[data-enter=point]", { delay: 0.15, stagger: 0.06 });
    },
    { scope: page },
  );

  return (
    <div ref={page} className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center gap-16 px-6 py-16 sm:gap-20">
        <div data-enter="hero" className="flex flex-col items-center gap-6 text-center">
          <Logo className="text-lg" />
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Answers you can prove.
          </h1>
          <p className="max-w-xl text-lg text-pretty text-muted-foreground">
            Ask questions about your PDFs. Every answer links to the page and passage it comes from,
            or Axiom says your documents don’t cover it.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Button asChild size="lg" className="h-11 rounded-full px-6 text-base">
              <Link href="/signup">Create an account</Link>
            </Button>
            <Button asChild size="lg" variant="ghost" className="h-11 rounded-full px-6 text-base">
              <Link href="/login">Sign in</Link>
            </Button>
          </div>
        </div>
        <ul className="grid gap-8 sm:grid-cols-3 sm:gap-10">
          {POINTS.map(({ icon: Icon, title, text }) => (
            <li key={title} data-enter="point" className="space-y-2">
              <Icon aria-hidden className="size-5 text-primary" />
              <h2 className="font-medium">{title}</h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
            </li>
          ))}
        </ul>
      </main>
      <footer className="mx-auto w-full max-w-4xl px-6 pb-6">
        <ApiStatus />
      </footer>
    </div>
  );
}
