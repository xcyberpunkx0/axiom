import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/sign-out-button";
import { WorkspaceRevision } from "@/components/workspace-revision";
import { createClient } from "@/lib/supabase/server";

export default async function WorkspacePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-6 px-6 py-12">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Workspace</h1>
        <SignOutButton />
      </header>
      <p className="text-sm text-zinc-600">Signed in as {user.email}</p>
      <WorkspaceRevision />
    </main>
  );
}
