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
import { createClient } from "@/lib/supabase/client";

export function Workspace({ userId, email }: { userId: string; email: string }) {
  // Created here, not at the root, so signing out discards everything it cached.
  const [queryClient] = useState(() => new QueryClient());
  useLeaveOnAccountChange(userId);

  const library = <p className="p-4 text-sm text-muted-foreground">No documents yet.</p>;
  const sources = (
    <p className="p-4 text-sm text-muted-foreground">Sources for an answer appear here.</p>
  );

  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex h-dvh flex-col text-sm">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b px-4">
          <h1 className="mr-auto text-base font-semibold tracking-tight">Axiom</h1>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="sm" className="md:hidden">
                Documents
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-80 max-w-[85vw]">
              <SheetTitle className="sr-only">Documents</SheetTitle>
              <SheetDescription className="sr-only">Upload and manage your PDFs</SheetDescription>
              {library}
            </SheetContent>
          </Sheet>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="sm" className="lg:hidden">
                Sources
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-96 max-w-[90vw]">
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
        <div className="flex min-h-0 flex-1">
          <aside aria-label="Documents" className="hidden w-72 shrink-0 border-r md:flex">
            {library}
          </aside>
          <main className="flex min-w-0 flex-1 flex-col" />
          <aside aria-label="Sources" className="hidden w-80 shrink-0 border-l lg:flex">
            {sources}
          </aside>
        </div>
      </div>
    </QueryClientProvider>
  );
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
