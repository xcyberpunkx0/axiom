import { z } from "zod";

export const NAME_MAX_LENGTH = 50;

// user_metadata is whatever the client sent: display text only, never identity.
const Names = z.object({
  first_name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
  last_name: z.string().trim().max(NAME_MAX_LENGTH).optional(),
});

/**
 * The names to greet and label the account with. Accounts without a usable first name get empty
 * strings, and the greeting says "Hi there": a guess from the email is often wrong.
 */
export function displayName(metadata: unknown) {
  const parsed = Names.safeParse(metadata);
  if (!parsed.success) return { first: "", last: "" };
  return { first: parsed.data.first_name, last: parsed.data.last_name ?? "" };
}

/** The rule sign-up and "Edit name" share (inputs also cap length): the error to show, or null. */
export function nameError(first: string, last: string): string | null {
  return first.trim() && last.trim() ? null : "Enter your first and last name.";
}
