"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SignOutButton } from "@/components/sign-out-button";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Chat } from "@/components/workspace/chat";
import { Library } from "@/components/workspace/library";
import { ApiError } from "@/lib/api-response";
import { statusChanges, useDocuments } from "@/lib/documents";
import { createClient } from "@/lib/supabase/client";

export function Workspace(props: { userId: string; email: string }) {
  // Created here, not at the root, so signing out discards everything it cached.
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <Panes {...props} />
    </QueryClientProvider>
  );
}

function Panes({ userId, email }: { userId: string; email: string }) {
  useLeaveOnAccountChange(userId);
  const announcement = useStatusAnnouncement();
  const [notice, setNotice] = useState<string | null>(null);

  const library = <Library onNotice={setNotice} />;
  const noticeBar = notice && (
    <div className="flex items-start gap-2 border-b bg-muted px-4 py-2">
      <p className="min-w-0 flex-1 wrap-anywhere">{notice}</p>
      <Button variant="ghost" size="xs" onClick={() => setNotice(null)}>
        Dismiss
      </Button>
    </div>
  );
  const sources = <p className="p-4 text-muted-foreground">Sources for an answer appear here.</p>;

  return (
    <div className="flex h-dvh flex-col text-sm">
      <p aria-live="polite" className="sr-only">
        {notice ?? announcement}
      </p>
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-4">
        <h1 className="mr-auto text-base font-semibold tracking-tight">Axiom</h1>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="ghost" size="sm" className="md:hidden">
              Documents
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-80 max-w-[85vw] gap-0">
            <SheetTitle className="sr-only">Documents</SheetTitle>
            <SheetDescription className="sr-only">Upload and manage your PDFs</SheetDescription>
            {library}
            {noticeBar}
          </SheetContent>
        </Sheet>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="ghost" size="sm" className="lg:hidden">
              Sources
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-96 max-w-[90vw] gap-0">
            <SheetTitle className="sr-only">Sources</SheetTitle>
            <SheetDescription className="sr-only">
              The passages behind the selected answer
            </SheetDescription>
            {sources}
          </SheetContent>
        </Sheet>
        <span className="mx-2 hidden max-w-64 truncate text-muted-foreground sm:inline">
          {email}
        </span>
        <SignOutButton />
      </header>
      {noticeBar}
      <div className="flex min-h-0 flex-1">
        <aside aria-label="Documents" className="hidden w-72 shrink-0 border-r md:flex">
          {library}
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <Chat />
        </main>
        <aside aria-label="Sources" className="hidden w-80 shrink-0 border-l lg:flex">
          {sources}
        </aside>
      </div>
    </div>
  );
}

function shouldRetry(failures: number, err: Error): boolean {
  // The API has already said no; asking again would get the same answer.
  return failures < 2 && !(err instanceof ApiError && err.status < 500);
}

/** Changes to the documents, for screen readers. */
function useStatusAnnouncement(): string {
  const { data } = useDocuments();
  const [previous, setPrevious] = useState(data);
  const [announcement, setAnnouncement] = useState("");
  if (data !== previous) {
    setPrevious(data);
    if (data && previous) setAnnouncement(statusChanges(previous, data));
  }
  return announcement;
}

// Tabs share one session cookie. If it changes hands, this tab must not go on showing one
// user's chat while its requests are made as another.
function useLeaveOnAccountChange(userId: string) {
  useEffect(() => {
    const { data } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") window.location.replace("/login");
      else if (session && session.user.id !== userId) window.location.reload();
    });
    return () => data.subscription.unsubscribe();
  }, [userId]);
}
