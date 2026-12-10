import { z } from "zod";

/** Monotonic per-user counter; 0 until the user's first document change. */
export const WorkspaceRevisionResponse = z.object({
  revision: z.number().int().nonnegative(),
});
export type WorkspaceRevisionResponse = z.infer<typeof WorkspaceRevisionResponse>;
