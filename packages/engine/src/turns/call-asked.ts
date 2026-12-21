// What a `message_bot` call asked (#3844), from the request as the call kept it, alone: one decoder
// and one rule, used by the live event and by a reread of the record alike, so the two always say
// the same. The other bot's first turn is never read for it.
import { MAX_ASKED_BOT_CHARS, MAX_ASKED_CHARS, type WorkItem } from "../wire/frames.ts";

/** A call's kept input as the record holds it (`items.input_json`), decoded: none when not kept. */
export function keptInput(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * What the call asked. `handoff`: "asked" when a `message_bot` hand-off from the call's own task
 * started its task, "other" for any other hand-off of that task, undefined for none. A call that
 * started a task through such a hand-off asked its kept `message`; a call the engine took as its
 * own, while it runs or once it was refused, asked its kept `message` of the kept `bot`. Nothing
 * for any other, nor when the input wasn't kept, couldn't be read, or names nothing.
 */
export function askedOfCall(call: {
  status: unknown;
  engineTool: unknown;
  handoff: "asked" | "other" | undefined;
  input: () => unknown;
}): Pick<WorkItem, "asked" | "askedBot"> {
  if (call.handoff === "other") return {};
  const named =
    call.handoff === "asked" ||
    (call.engineTool === "message_bot" && (call.status === "running" || call.status === "failed"));
  if (!named) return {};
  const given = call.input();
  const { bot, message } = (typeof given === "object" && given !== null ? given : {}) as Record<
    string,
    unknown
  >;
  if (typeof message !== "string" || message === "") return {};
  const asked = message.slice(0, MAX_ASKED_CHARS);
  if (call.handoff === "asked") return { asked };
  return typeof bot === "string" && bot !== ""
    ? { asked, askedBot: bot.slice(0, MAX_ASKED_BOT_CHARS) }
    : {};
}
