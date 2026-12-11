import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace/workspace";
import { createClient } from "@/lib/supabase/server";

export default async function WorkspacePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return <Workspace userId={user.id} email={user.email ?? ""} />;
}
