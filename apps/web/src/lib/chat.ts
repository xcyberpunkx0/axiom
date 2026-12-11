import {
  ChatAnswer,
  ChatStatusEvent,
  ErrorEnvelope,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_TURNS,
  type HistoryTurn,
} from "@axiom/contracts";
import { authorizedFetch } from "@/lib/api-client";
import { ApiError, parseApiResponse } from "@/lib/api-response";
import { readSse } from "@/lib/sse";

export async function askQuestion({
  question,
  history,
  signal,
  onStatus,
}: {
  question: string;
  history: HistoryTurn[];
  signal: AbortSignal;
  onStatus: (status: ChatStatusEvent) => void;
}): Promise<ChatAnswer> {
  const res = await authorizedFetch("/api/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, history: buildHistory(history) }),
    signal,
  });
  return readAnswer(res, onStatus);
}

/** Reads the chat stream. A failure before the stream opens is a plain JSON error. */
export async function readAnswer(
  res: Response,
  onStatus: (status: ChatStatusEvent) => void,
): Promise<ChatAnswer> {
  if (!res.ok) return parseApiResponse(res, ChatAnswer);
  if (!res.body) throw cutOff();

  for await (const { event, data } of readSse(res.body)) {
    const body = parseJson(data);
    if (event === "status") {
      const status = ChatStatusEvent.safeParse(body);
      if (status.success) onStatus(status.data);
    } else if (event === "answer") {
      const answer = ChatAnswer.safeParse(body);
      if (answer.success) return answer.data;
      throw new ApiError(500, "INTERNAL", "Unexpected response from the server", null);
    } else if (event === "error") {
      const envelope = ErrorEnvelope.safeParse(body);
      if (!envelope.success) break;
      const { code, message, requestId } = envelope.data.error;
      throw new ApiError(500, code, message, requestId);
    }
  }
  throw cutOff();
}

const cutOff = () => new ApiError(500, "INTERNAL", "The answer was cut off. Ask again.", null);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The newest turns that fit the API's limits. Only used to make follow-ups standalone. */
export function buildHistory(turns: HistoryTurn[]): HistoryTurn[] {
  const history = turns.slice(-MAX_HISTORY_TURNS);
  const size = () => history.reduce((n, t) => n + t.question.length + t.answer.length, 0);
  while (history.length > 1 && size() > MAX_HISTORY_CHARS) history.shift();
  const [only] = history;
  if (only && size() > MAX_HISTORY_CHARS) {
    history[0] = {
      ...only,
      answer: only.answer.slice(0, MAX_HISTORY_CHARS - only.question.length),
    };
  }
  return history;
}
