// Test-only helpers. Not imported by server.ts, so never bundled.
import { createLogger } from "./shared/logger";

export const validEnvSource = {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:3000",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
  OPENAI_API_KEY: "test-openai-key",
  EMBEDDING_MODEL: "text-embedding-3-small",
  GENERATION_MODEL: "test-generation-model",
  VISION_MODEL: "test-vision-model",
  RELEVANCE_FLOOR: "0.3",
};

/** A logger that writes JSON lines into memory so tests can inspect them. */
export function createCaptureLogger() {
  const lines: string[] = [];
  const logger = createLogger("info", { write: (msg: string) => void lines.push(msg) });
  return {
    logger,
    text: () => lines.join(""),
    entries: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
