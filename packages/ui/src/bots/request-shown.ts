// A new bot's first request in its chat (#6639): from the frame its chat opens in until the chat's
// own record has it, as a message that is being sent. Nothing between says to write one.
import { emptyActivity, type OutgoingMessage, type Task, type Transcript } from "@clawtrate/core";
import { useMemo, useState } from "react";
import { requestIsLeft, sentIdOf } from "./request-kept.ts";
import type { SetupAsk } from "./setup-ask.ts";

/** `message`: its row until the host has one. `seen`: the chat has had it. */
type Request = { botId: string; message: OutgoingMessage; seen: boolean };
export type RequestAsk = {
  state: SetupAsk["state"];
  request?: string | undefined;
  id?: string | undefined;
};

/** The chat has it: on its way to the engine, or in its history. */
function has(chat: Transcript | undefined, { message: { id } }: Request): boolean {
  // By its ids alone: the one it went under, or the host's own for it. Where the host sent it and named
  // none, its own row is there.
  const host = sentIdOf(id);
  if (host === null) return true;
  const ids: (string | undefined)[] = host === undefined ? [id] : [id, host];
  return (
    chat !== undefined &&
    (chat.outbox.some((message) => ids.includes(message.id)) ||
      chat.items.some((item) => ids.includes(item.idempotencyKey) || ids.includes(item.messageId)))
  );
}

const loading = (sessionKey: string): Transcript => ({
  ...emptyActivity,
  ...{ sessionKey, status: "loading", items: [], error: null, hasMore: false, live: null },
  ...{ linkedRuns: {}, interSession: [], mcpTools: {}, loadedAt: null },
});

/** With nothing to take back: the host has no row for it yet. */
const sending = (id: string, text: string): OutgoingMessage => ({
  ...{ id, text, mode: "new", status: "sending", runId: null, messageSeq: null, leftAt: null },
  ...{ createdAt: Date.now(), error: null, attachments: [] },
});

/** The chat `given` of the open `task` with its bot's first request, while `ask` holds or sends it. */
export function useWithRequest(
  given: Transcript | undefined,
  task: Task | null,
  ask: RequestAsk | null,
): Transcript | undefined {
  const [request, setRequest] = useState<Request | null>(null);
  const { request: text, id } = ask ?? {};
  const main = task?.isMain === true ? task : null;
  const unsent = ask?.state === "unasked";
  let now = request;
  if (main && !unsent && text !== undefined && id !== undefined && id !== request?.message.id)
    now = { botId: main.botId, message: sending(id, text), seen: false };
  // Not sent, its line says so in the chat instead. Another chat has none of it.
  else if (request && (request.botId !== main?.botId || unsent)) now = null;
  // Nobody knows whether it was sent: its own row says so (`WaitingSends`).
  if (now && requestIsLeft(now.message.id)) now = null;
  if (now && !now.seen && has(given, now)) now = { ...now, seen: true };
  if (now !== request) setRequest(now);
  const key = main?.key;
  const message = now && !now.seen ? now.message : null;
  return useMemo(() => {
    if (key === undefined || message === null) return given;
    const chat = given ?? loading(key);
    return { ...chat, outbox: [...chat.outbox, message] };
  }, [given, key, message]);
}
