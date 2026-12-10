import { pino, type DestinationStream, type Logger } from "pino";

export type { Logger };

// Allowlists, not denylists: bodies, query strings, headers and arbitrary
// error properties (body-parser puts the raw body on err.body) never reach logs.
export const serializers = {
  req: (req: { id?: unknown; method?: string; url?: string }) => ({
    id: req.id,
    method: req.method,
    path: req.url?.split("?")[0],
  }),
  res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
  err: (err: { type?: string; message?: string; code?: unknown; stack?: string }) => ({
    // pino's std error serializer exposes the class name as `type`.
    name: err.type,
    message: err.message,
    code: err.code,
    stack: err.stack,
  }),
};

export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = {
    level,
    serializers: {
      ...serializers,
      err: (err: Error) => serializers.err(pino.stdSerializers.err(err)),
    },
    // Backstop in case a header object is ever logged directly.
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
      censor: "[redacted]",
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
