import { z } from "zod";

const nonEmpty = z.string().trim().min(1);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const DatabaseUrl = nonEmpty
  .refine((value) => ["postgres:", "postgresql:"].includes(parseUrl(value)?.protocol ?? ""), {
    message: "Must be a postgres:// or postgresql:// URL",
  })
  // pg-boss needs session-level features the transaction pooler (6543) lacks.
  .refine((value) => parseUrl(value)?.port !== "6543", {
    message: "Port 6543 is the transaction pooler; use the session pooler (5432)",
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  WEB_ORIGIN: z.url(),

  SUPABASE_URL: z.url(),
  SUPABASE_PUBLISHABLE_KEY: nonEmpty,
  // A connection string pasted here boots fine but every admin call fails later.
  SUPABASE_SERVICE_ROLE_KEY: nonEmpty.refine((value) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(value), {
    message: "Looks like a URL; expected the service-role (sb_secret_...) key",
  }),
  DATABASE_URL: DatabaseUrl,
  // Unset, each process uses its own default (server.ts, worker.ts).
  DB_POOL_MAX: z.coerce.number().int().min(1).optional(),

  OPENAI_API_KEY: nonEmpty,
  EMBEDDING_MODEL: nonEmpty,
  GENERATION_MODEL: nonEmpty,
  VISION_MODEL: nonEmpty,

  RELEVANCE_FLOOR: z.coerce.number().min(0).max(1),

  MAX_FILE_SIZE_MB: z.coerce.number().int().positive().default(20),
  MAX_DOCUMENT_PAGES: z.coerce.number().int().positive().default(300),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(20),
});

export type Env = z.infer<typeof EnvSchema>;

export class EnvError extends Error {
  override name = "EnvError";
}

/**
 * Validates the environment. The error lists variable names and rule messages
 * only: values (keys, connection strings) are never echoed.
 */
export function loadEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (result.success) return result.data;

  const lines = result.error.issues.map(
    (issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`,
  );
  throw new EnvError(`Invalid environment configuration:\n${lines.join("\n")}`);
}
