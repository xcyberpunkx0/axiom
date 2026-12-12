import { z } from "zod";

export const NAME_MAX_LENGTH = 50;

// user_metadata is whatever the client sent at sign-up: display text only, never identity.
const Names = z.object({
  first_name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
  last_name: z.string().trim().max(NAME_MAX_LENGTH).optional(),
});

function fromEmail(email: string) {
  const name = email.split("@")[0]?.split(/[._+-]/)[0] ?? "";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The names to greet and label the account with. Accounts created before sign-up asked for a
 * name, or with unusable metadata, fall back to a first name derived from the email.
 */
export function displayName(metadata: unknown, email: string) {
  const parsed = Names.safeParse(metadata);
  if (!parsed.success) return { first: fromEmail(email), full: "" };
  const { first_name, last_name = "" } = parsed.data;
  return { first: first_name, full: `${first_name} ${last_name}`.trim() };
}
