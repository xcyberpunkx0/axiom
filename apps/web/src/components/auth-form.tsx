"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { LogoMark } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { NAME_MAX_LENGTH, nameError } from "@/lib/profile";
import { createClient } from "@/lib/supabase/client";

// Matches the minimum password length configured in Supabase Auth.
const MIN_PASSWORD_LENGTH = 8;

type Mode = "login" | "signup";

export const FIELD =
  "h-10 rounded-full border border-input bg-background px-4 font-normal outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const COPY: Record<
  Mode,
  { title: string; submit: string; alt: string; altHref: string; altLabel: string }
> = {
  login: {
    title: "Sign in",
    submit: "Sign in",
    alt: "No account yet?",
    altHref: "/signup",
    altLabel: "Sign up",
  },
  signup: {
    title: "Create an account",
    submit: "Sign up",
    alt: "Already have an account?",
    altHref: "/login",
    altLabel: "Sign in",
  },
};

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const copy = COPY[mode];

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const firstName = String(form.get("first_name") ?? "").trim();
    const lastName = String(form.get("last_name") ?? "").trim();

    const invalidName = mode === "signup" && nameError(firstName, lastName);
    if (invalidName) {
      setError(invalidName);
      return;
    }
    if (mode === "signup" && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);
    const supabase = createClient();
    // Email confirmation is off, so signUp returns a session and signs the user in.
    const { error: authError } =
      mode === "signup"
        ? await supabase.auth.signUp({
            email,
            password,
            // Display only: shown in the greeting and the account menu, never used as identity.
            options: { data: { first_name: firstName, last_name: lastName } },
          })
        : await supabase.auth.signInWithPassword({ email, password });

    if (authError) {
      setError(authError.message);
      setPending(false);
      return;
    }
    router.replace("/workspace");
    router.refresh();
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm space-y-6 rounded-2xl border bg-card p-6 sm:p-8">
        <Link href="/" aria-label="Axiom home" className="inline-flex rounded-lg">
          <LogoMark className="size-8" />
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{copy.title}</h1>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          {mode === "signup" && (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                First name
                <input
                  name="first_name"
                  required
                  maxLength={NAME_MAX_LENGTH}
                  autoComplete="given-name"
                  className={FIELD}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                Last name
                <input
                  name="last_name"
                  required
                  maxLength={NAME_MAX_LENGTH}
                  autoComplete="family-name"
                  className={FIELD}
                />
              </label>
            </div>
          )}
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Email
            <input name="email" type="email" required autoComplete="email" className={FIELD} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Password
            <input
              name="password"
              type="password"
              required
              minLength={mode === "signup" ? MIN_PASSWORD_LENGTH : undefined}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              className={FIELD}
            />
          </label>
          {error && (
            <p role="alert" className="flex gap-2 text-sm text-destructive">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
          )}
          <Button type="submit" size="lg" className="h-10" disabled={pending}>
            {pending ? "Please wait…" : copy.submit}
          </Button>
        </form>
        <p className="text-sm text-muted-foreground">
          {copy.alt}{" "}
          <Link
            href={copy.altHref}
            className="font-medium text-foreground underline underline-offset-4"
          >
            {copy.altLabel}
          </Link>
        </p>
      </div>
    </main>
  );
}
