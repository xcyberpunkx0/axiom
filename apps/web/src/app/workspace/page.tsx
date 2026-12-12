import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace/workspace";
import { displayName } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

export default async function WorkspacePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const email = user.email ?? "";
  const { first, full } = displayName(user.user_metadata, email);
  return <Workspace userId={user.id} email={email} firstName={first} fullName={full} />;
}
