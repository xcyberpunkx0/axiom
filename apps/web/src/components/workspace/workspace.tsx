"use client";

import { WorkspaceRevisionResponse, type Citation } from "@axiom/contracts";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Logo } from "@/components/logo";
import { UserMenu } from "@/components/sign-out-button";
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
  const [collapsed, setCollapsed] = useState(false);
  const wide = useWide();

  const noticeBar = notice && (
    <div className="mx-auto flex w-full max-w-[760px] items-start gap-2 px-4 pt-2">
      <p className="min-w-0 flex-1 rounded-2xl bg-muted px-4 py-2 wrap-anywhere">{notice}</p>
      <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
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
    setSourcesOpen(true);
  }

  return (
    <div className="flex h-dvh bg-background text-sm">
      <h1 className="sr-only">Axiom</h1>
      <p aria-live="polite" className="sr-only">
        {notice ?? announcement}
      </p>
      <aside
        aria-label="Documents"
        className={cn(
          "hidden shrink-0 flex-col overflow-hidden bg-sidebar transition-[width] duration-200 ease-out md:flex",
          collapsed ? "w-16" : "w-70",
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 px-3">
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 rounded-full"
            aria-expanded={!collapsed}
            aria-controls="documents-panel"
            aria-label={collapsed ? "Expand documents" : "Collapse documents"}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
          {!collapsed && <Logo />}
        </div>
        <div id="documents-panel" className="flex min-h-0 flex-1">
          <Library onNotice={setNotice} rail={collapsed} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1 px-3">
          <Sheet>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="rounded-full md:hidden"
                aria-label="Documents"
              >
                <Menu />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-80 max-w-[85vw] gap-0 bg-sidebar">
              <SheetTitle className="sr-only">Documents</SheetTitle>
              <SheetDescription className="sr-only">Upload and manage your PDFs</SheetDescription>
              <Library onNotice={setNotice} />
            </SheetContent>
          </Sheet>
          <Logo className="md:hidden" />
          <div className="ml-auto">
            <UserMenu email={email} />
          </div>
        </header>
        {noticeBar}
        <main className="flex min-h-0 flex-1 flex-col">
          <Chat onCite={showSource} email={email} onNotice={setNotice} />
        </main>
      </div>
      <Sheet
        open={sourcesOpen}
        onOpenChange={(open) => {
          if (open) returnFocus.current = null;
          setSourcesOpen(open);
        }}
      >
        <SheetContent
          ref={drawer}
          side={wide ? "right" : "bottom"}
          className={cn(
            "gap-0 bg-background",
            wide ? "w-[420px] max-w-[90vw] sm:max-w-[420px]" : "max-h-[85dvh] rounded-t-2xl",
          )}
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
          <SheetTitle className="px-4 pt-4 text-base font-semibold">Sources</SheetTitle>
          <SheetDescription className="sr-only">
            The passages behind the selected answer
          </SheetDescription>
          <SourcesPanel citations={cited.citations} selected={cited.selected} />
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** The sources panel slides in from the right on wide screens, up from the bottom on phones. */
function useWide() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(min-width: 1024px)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(min-width: 1024px)").matches,
    () => true,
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
