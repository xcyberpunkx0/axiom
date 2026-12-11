// Test-only helpers. Not imported by server.ts, so never bundled.
import { PDFDocument } from "pdf-lib";
import type { DocumentService } from "./services/document-service";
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

const unexpected = () => Promise.reject(new Error("unexpected document call"));
/** For apps whose test never changes a document. */
export const noDocuments: DocumentService = {
  upload: unexpected,
  replace: unexpected,
  retry: unexpected,
  remove: unexpected,
  fileUrl: unexpected,
};

/** For apps whose test never chats. */
export const noChat = () => Promise.reject(new Error("unexpected question"));

/** The events in a `text/event-stream` body, in order. */
export function parseSse(body: string): { event: string; data: unknown }[] {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => {
      const [, event, data] = /^event: (\w+)\ndata: (.+)$/.exec(frame) ?? [];
      if (!event || !data) throw new Error(`not an event: ${frame}`);
      return { event, data: JSON.parse(data) as unknown };
    });
}

/** A valid PDF. Different titles give different bytes. */
export async function createPdf(pages = 1, title = "Test"): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  for (let i = 0; i < pages; i++) doc.addPage();
  return Buffer.from(await doc.save());
}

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
