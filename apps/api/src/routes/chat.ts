import { ChatRequest, type ChatAnswer, type ChatStatusEvent } from "@axiom/contracts";
import { Router } from "express";
import type { Env } from "../config/env";
import { createUserClient, type TokenVerifier } from "../infrastructure/supabase";
import { getAuth, requireAuth } from "../middleware/auth";
import { toErrorEnvelope } from "../middleware/error-handler";
import { createChatRateLimit } from "../middleware/rate-limit";
import type { AnswerQuestion } from "../services/chat-service";
import { AppError } from "../shared/errors";

type Message =
  | { event: "status"; data: ChatStatusEvent }
  | { event: "answer"; data: ChatAnswer }
  | { event: "error"; data: ReturnType<typeof toErrorEnvelope>["body"] };

export function chatRouter({
  env,
  verifyToken,
  answerQuestion,
}: {
  env: Env;
  verifyToken: TokenVerifier;
  answerQuestion: AnswerQuestion;
}) {
  const router = Router();

  router.post("/chat", requireAuth(verifyToken), createChatRateLimit(), async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    const body = ChatRequest.safeParse(req.body);
    if (!body.success) throw AppError.validationFailed();

    // Also fires after a normal end, when there is nothing left to abort.
    const abort = new AbortController();
    res.on("close", () => abort.abort());

    // The first message opens the stream, so anything that fails earlier is an ordinary JSON error.
    const send = ({ event, data }: Message) => {
      if (abort.signal.aborted) return;
      if (!res.headersSent) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          // Stops nginx-style proxies from holding the events back.
          "X-Accel-Buffering": "no",
        });
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const answer = await answerQuestion(
        {
          userId,
          db: createUserClient(env, accessToken),
          request: body.data,
          signal: abort.signal,
        },
        (data) => send({ event: "status", data }),
      );
      send({ event: "answer", data: answer });
    } catch (err) {
      // Nobody is left to tell, and giving up is not a failure.
      if (abort.signal.aborted) return;
      if (!res.headersSent) throw err;
      send({ event: "error", data: toErrorEnvelope(err, req).body });
    }
    res.end();
  });

  return router;
}
