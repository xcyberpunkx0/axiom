"use client";

import { LogOut, UserPen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { EditNameDialog } from "@/components/edit-name-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeItems } from "@/components/theme-menu";
import { createClient } from "@/lib/supabase/client";

/** The signed-in account, with name editing, the theme switch and sign out. */
export function UserMenu({
  email,
  firstName,
  lastName,
}: {
  email: string;
  firstName: string;
  lastName: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const name = `${firstName} ${lastName}`.trim();

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Account: ${name || email}`}
          className="grid size-8 place-items-center rounded-full bg-foreground text-sm font-medium text-background uppercase outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {(name || email).charAt(0) || "?"}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="max-w-64">
            {name && <span className="block truncate font-medium text-foreground">{name}</span>}
            <span className="block truncate">{email}</span>
          </DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <UserPen aria-hidden />
            Edit name
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <ThemeItems />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOut aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <EditNameDialog
        open={editing}
        onOpenChange={setEditing}
        firstName={firstName}
        lastName={lastName}
      />
    </>
  );
}
