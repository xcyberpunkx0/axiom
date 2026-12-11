"use client";

import { WorkspaceRevisionResponse, type Citation } from "@axiom/contracts";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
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
import { SourcesPanel } from "@/components/workspace/sources-panel";
import { apiFetch } from "@/lib/api-client";
import { ApiError } from "@/lib/api-response";
import { DOCUMENTS_KEY, statusChanges, useDocuments } from "@/lib/documents";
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
  useRefreshOnRevision();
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
  const [cited, setCited] = useState<{ citations: Citation[]; selected: number }>({
    citations: [],
    selected: 0,
  });
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const drawer = useRef<HTMLDivElement>(null);
  // The chip that opened the drawer, to return to when it closes.
  const returnFocus = useRef<HTMLElement | null>(null);

  function showSource(citations: Citation[], selected: number) {
    setCited({ citations, selected });
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Wide screens show the panel beside the chat already.
    if (!window.matchMedia("(min-width: 1024px)").matches) setSourcesOpen(true);
  }

  const sources = <SourcesPanel citations={cited.citations} selected={cited.selected} />;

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
        <Sheet
          open={sourcesOpen}
          onOpenChange={(open) => {
            if (open) returnFocus.current = null;
            setSourcesOpen(open);
          }}
        >
          <SheetTrigger asChild>
            <Button variant="ghost" size="sm" className="lg:hidden">
              Sources
            </Button>
          </SheetTrigger>
          <SheetContent
            ref={drawer}
            side="right"
            className="w-96 max-w-[90vw] gap-0"
            onOpenAutoFocus={(event) => {
              const source = drawer.current?.querySelector<HTMLElement>("[data-selected=true]");
              if (!source) return;
              event.preventDefault();
              source.focus();
            }}
            onCloseAutoFocus={(event) => {
              if (!returnFocus.current?.isConnected) return;
              event.preventDefault();
              returnFocus.current.focus();
            }}
          >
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
          <Chat onCite={showSource} />
        </main>
        <aside aria-label="Sources" className="hidden w-80 shrink-0 border-l lg:flex">
          {sources}
        </aside>
      </div>
    </div>
  );
}

// Another tab or device may change the documents. The list only polls while something is
// processing, so a cheap revision check tells it when to look again.
function useRefreshOnRevision() {
  const queryClient = useQueryClient();
  const { data: revision } = useQuery({
    queryKey: ["workspace-revision"],
    queryFn: () => apiFetch("/api/v1/workspace/revision", WorkspaceRevisionResponse),
    select: (data) => data.revision,
    refetchInterval: 10_000,
  });
  const seen = useRef(revision);
  useEffect(() => {
    if (revision === undefined || revision === seen.current) return;
    if (seen.current !== undefined) void queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY });
    seen.current = revision;
  }, [revision, queryClient]);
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
