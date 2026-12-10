import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * pino-http's genReqId: reuse a well-formed incoming X-Request-Id so traces
 * join up across services, otherwise mint one. Read it later as String(req.id).
 */
export function genReqId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers["x-request-id"];
  const id = typeof incoming === "string" && SAFE_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", id);
  return id;
}
