"use client";

import { Dialog } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FIELD } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { NAME_MAX_LENGTH, nameError } from "@/lib/profile";
import { createClient } from "@/lib/supabase/client";

type Names = { firstName: string; lastName: string };

/** Change the display name. It only feeds the greeting and the account menu, never identity. */
export function EditNameDialog({
  open,
  onOpenChange,
  ...names
}: Names & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 grid w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl bg-popover p-5 text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
          <Dialog.Title className="text-lg font-medium">Edit name</Dialog.Title>
          <Dialog.Description className="sr-only">
            Your name is shown in the greeting and the account menu.
          </Dialog.Description>
          {/* Content unmounts on close, so each opening starts from the saved names. */}
          <NameForm {...names} onDone={() => onOpenChange(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NameForm({ firstName, lastName, onDone }: Names & { onDone: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const first = String(form.get("first_name") ?? "").trim();
    const last = String(form.get("last_name") ?? "").trim();
    const invalid = nameError(first, last);
    if (invalid) {
      setError(invalid);
      return;
    }

    setPending(true);
    setError(null);
    const { error: authError } = await createClient().auth.updateUser({
      data: { first_name: first, last_name: last },
    });
    setPending(false);
    if (authError) {
      setError(authError.message);
      return;
    }
    onDone();
    // The workspace page reads the name on the server; refresh re-reads it.
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      <div className="grid grid-cols-2 gap-3">
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          First name
          <input
            name="first_name"
            defaultValue={firstName}
            required
            maxLength={NAME_MAX_LENGTH}
            autoComplete="given-name"
            className={`${FIELD} w-full`}
          />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Last name
          <input
            name="last_name"
            defaultValue={lastName}
            required
            maxLength={NAME_MAX_LENGTH}
            autoComplete="family-name"
            className={`${FIELD} w-full`}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </Dialog.Close>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
