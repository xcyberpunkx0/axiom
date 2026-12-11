import Link from "next/link";
import { ApiStatus } from "@/components/api-status";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-4 px-6">
      <h1 className="text-4xl font-semibold tracking-tight">Axiom</h1>
      <p className="text-lg text-muted-foreground">
        Ask questions about your PDFs and get answers backed by page-level citations.
      </p>
      <p className="flex gap-4 text-sm font-medium">
        <Link href="/login" className="underline">
          Sign in
        </Link>
        <Link href="/signup" className="underline">
          Create an account
        </Link>
      </p>
      <ApiStatus />
    </main>
  );
}
