"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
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

/** The signed-in account, with the theme switch and sign out. */
export function UserMenu({ email, name }: { email: string; name: string }) {
  const router = useRouter();

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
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
        <DropdownMenuSeparator />
        <ThemeItems />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut aria-hidden />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
