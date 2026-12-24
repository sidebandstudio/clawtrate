// What a read of a channel passes on of Slack's messages (#4187): when, whose by a number, the words
// and the names of files. No id of a person, no profile, no picture, no reaction and no preview.
import {
  CHAT_FILES_MAX,
  CHAT_READ_MAX_BYTES,
  CHAT_READ_TEXT_MAX,
  utf8Length,
  type ChatRead,
  type ChatReadMessage,
} from "@clawtrate/core";
import { record, stableId } from "./slack.ts";

/** What someone wrote. Every other kind is a notice: a join, a new topic, a pin. */
const WRITTEN = new Set<unknown>([
  undefined,
  "bot_message",
  "file_share",
  "me_message",
  "thread_broadcast",
]);
const FILE_NAME_MAX = 255;

type Whose = (id: string) => ChatReadMessage["by"];

/** Whether one of Slack's own times is after another. They are seconds with six more digits. */
export const newer = (one: string, other: string): boolean =>
  one.length === other.length ? one > other : one.length > other.length;

/** Slack's codes as what they stand for. A person is who they are in this one answer. */
const wordsOf = (text: string, whose: Whose): string =>
  text
    .replace(/<([^<>]*)>/g, (_, code: string) => {
      const [what = "", name] = code.split("|", 2);
      const id = what.slice(1);
      if (what.startsWith("@")) {
        const by = whose(id);
        return by === "you" ? "@The person" : by === "app" ? "@Clawtrate" : `@Person ${by}`;
      }
      if (what.startsWith("#")) return name ? `#${name}` : "#another-channel";
      if (/^!(here|channel|everyone)$/.test(what)) return `@${id}`;
      if (what.startsWith("!")) return name ?? "@a group";
      return name === undefined || what.endsWith(name) ? (name ?? what) : `${name} (${what})`;
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/**
 * What Slack gave, in any order, as the engine gets it: oldest first, and never too long. A post under
 * the bot's own name can come with no user, so the app's are known by its id too.
 */
export function readOf(
  given: readonly Record<string, unknown>[],
  { app, more, you }: { you: string; app: { user: string; id: string | undefined }; more: boolean },
): ChatRead {
  const people = new Map<string, number>();
  const whose: Whose = (id) => {
    if (id === you) return "you";
    if (id === app.user) return "app";
    const number = people.get(id) ?? people.size + 1;
    people.set(id, number);
    return number;
  };
  const read = given
    .toSorted((a, b) => (newer(String(a.ts), String(b.ts)) ? 1 : -1))
    .flatMap(
      ({ app_id, bot_id, bot_profile, files, subtype, text, ts, user }): ChatReadMessage[] => {
        const at = stableId(ts);
        const id = stableId(user) ?? stableId(bot_id);
        if (at === null || id === null || !WRITTEN.has(subtype)) return [];
        const sender = app_id ?? record(bot_profile)?.app_id;
        const by = app.id !== undefined && sender === app.id ? "app" : whose(id);
        const words = typeof text === "string" ? wordsOf(text, whose).trim() : "";
        const names = (Array.isArray(files) ? files : [])
          .flatMap((file) => record(file)?.name ?? [])
          .filter((name): name is string => typeof name === "string" && name !== "")
          .slice(0, CHAT_FILES_MAX)
          .map((name) => name.slice(0, FILE_NAME_MAX));
        if (words === "" && names.length === 0) return [];
        return [
          {
            at,
            by,
            // Never half of a sign that takes two.
            text: words.slice(0, CHAT_READ_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, ""),
            ...(words.length > CHAT_READ_TEXT_MAX && { cut: true as const }),
            ...(names.length > 0 && { files: names }),
          },
        ];
      },
    );
  let room = CHAT_READ_MAX_BYTES;
  const fits = read.findLastIndex((message) => (room -= utf8Length(JSON.stringify(message))) < 0);
  const left = fits + 1;
  return {
    messages: read.slice(left),
    ...(more && { more }),
    ...(left > 0 && { left }),
  };
}
