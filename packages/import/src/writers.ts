// Who wrote what stands in a person's place in an OpenClaw chat: by the kind of chat, which its key
// says, or in any other chat by each message's own fields (`saidOf`); never by its text. The shapes
// of a key are those of OpenClaw's src/sessions/session-chat-type-shared.ts (MIT, commit 82cdef4).
import { GROUPS, type Said, type SaidMessage } from "./message.ts";
import { parseAgentKey } from "./session-key.ts";
import type { OpenClawMessage, OpenClawWriter } from "./types.ts";

/** One person who writes through a service. */
const DIRECT = /^(?!hook:|agent:)(?:[^:]+:){0,2}(?:direct|dm):[^:]/;

/** The keys, after `agent:<id>:`, of chats where the person's place holds others' words. */
const OTHERS: readonly [RegExp, Exclude<OpenClawWriter["who"], "owner">][] = [
  // A webhook's: `hook:<id>`, or `hook:<name>:<id>`.
  [/^hook:(?:([^:]+):)?[^:]/, "webhook"],
  [DIRECT, "person"],
  // A group or a channel, with its topics and threads; then as an older OpenClaw named them.
  [/^(?:[^:]+:){0,2}(?:group|channel):[^:]/, "person"],
  [/^(?:whatsapp:)?[^:]+@g\.us$/, "person"],
  [/^discord:(?:[^:]+:)?guild-[^:]+:channel-[^:]+$/, "person"],
];

/** A chat's key after its bot, as the shapes are matched. */
const restOf = (key: string): string => (parseAgentKey(key)?.rest ?? key).toLowerCase();

/** Who writes in a chat, as its key alone proves it; undefined where each message has to say. */
export function writerByKey(key: string): OpenClawWriter | undefined {
  const rest = restOf(key);
  // A second `agent:` is a plugin's own name for a chat.
  if (rest.startsWith("agent:")) return undefined;
  for (const [shape, who] of OTHERS) {
    const found = shape.exec(rest);
    if (found) return { who, ...(found[1] !== undefined && { name: found[1] }) };
  }
  return undefined;
}

/** Whether a chat was one to one, as its key says. */
export const isDirect = (key: string): boolean => DIRECT.test(restOf(key));

/** Marks each writer with no name whose message follows another such, with no named one between. */
export function markSame(): (writer: OpenClawWriter) => OpenClawWriter {
  let unnamed = false;
  return (writer) => {
    const same = unnamed && writer.name === undefined;
    unnamed = writer.name === undefined;
    return same ? { ...writer, same } : writer;
  };
}

/**
 * Whether only the chat's entry says it is a group's. Never of a bot's main chat, whose key has no
 * parts: its entry says what kind of chat it last heard from.
 */
const groupByEntry = (key: string, chatType: unknown): boolean =>
  GROUPS.has(chatType) && /^(?!main:).+:/.test(restOf(key));

/**
 * A chat's messages, each in the person's place with who wrote it, where that is known. `chatType`
 * is what the chat's entry says of it.
 */
export async function* withWriters(
  key: string,
  chatType: unknown,
  messages: AsyncIterable<SaidMessage>,
): AsyncGenerator<OpenClawMessage> {
  const others = writerByKey(key) ?? (groupByEntry(key, chatType) ? { who: "person" } : undefined);
  const writerOf = ({ from, name }: Said): OpenClawWriter | undefined => {
    if (others?.who === "webhook") return others;
    if (others === undefined && from === "app") return { who: "owner" };
    return others || from === "group"
      ? { who: "person", ...(name !== undefined && { name }) }
      : undefined;
  };
  const marked = isDirect(key) ? markSame() : undefined;
  for await (const { said, ...message } of messages) {
    let writer = said && writerOf(said);
    // One with no words of its own isn't brought over.
    if (writer && marked && message.text.trim() !== "") writer = marked(writer);
    yield { ...message, ...(writer && { writer }) };
  }
}
