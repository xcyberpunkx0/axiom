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

  const { first, last } = displayName(user.user_metadata);
  return <Workspace userId={user.id} email={user.email ?? ""} firstName={first} lastName={last} />;
}
