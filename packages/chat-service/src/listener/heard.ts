// Which of the messages Discord tells the listener about are for the app: a direct message, or one
// that names the app itself in its text. One that names a role instead may be meant for it too. Every
// other one ends here, unread.
import { record } from "../slack.ts";
import { filesOf, quotedOf, snowflake, type Heard } from "./protocol.ts";

/** An ordinary message and a reply. Every other type is a notice of Discord's. */
const WRITTEN = new Set([0, 19]);
const DIRECT = 1;
/** A thread under an announcement, one everyone can see, and a private one. */
const THREADS = new Set<unknown>([10, 11, 12]);
const FORWARD = 1;

/** What a person wrote just now. */
function writtenIn(raw: Record<string, unknown>) {
  const { id, channel_id: channel, content } = raw;
  const author = record(raw.author);
  const user = author?.id;
  if (!snowflake(id) || !snowflake(channel) || !snowflake(user) || typeof content !== "string")
    return null;
  if (author?.bot === true || raw.webhook_id !== undefined || !WRITTEN.has(Number(raw.type)))
    return null;
  if (raw.edited_timestamp !== undefined && raw.edited_timestamp !== null) return null;
  return { id, channel, content, user };
}

/** The roles someone named in a server. Discord lists them whether or not it gives the text. */
export function rolesIn(raw: Record<string, unknown>) {
  const { guild_id: server, mention_roles: named } = raw;
  const roles = Array.isArray(named) ? named.filter(snowflake) : [];
  const written = roles.length > 0 && snowflake(server) ? writtenIn(raw) : null;
  if (!written) return null;
  const { channel, id, user } = written;
  return { id, server: String(server), channel, user, roles };
}

export function heardIn(raw: Record<string, unknown>, me: string): Heard | null {
  const written = writtenIn(raw);
  if (!written) return null;
  const { id, channel, content, user } = written;
  const { guild_id } = raw;
  const mark = new RegExp(`<@!?${me}>`, "g");
  const text = content.replace(mark, " ").trim();
  const files = filesOf(raw.attachments);
  const answered = record(raw.referenced_message);
  const by = record(answered?.author)?.id;
  // Its bot knows what the app handed over itself.
  const theirs = by === me ? [] : quotedOf(answered?.attachments);
  const quoted = theirs.length > 0 && { quoted: { own: by === user, files: theirs } };
  if (guild_id !== undefined) {
    // A reply mentions whoever it answers, so the text has to name the app too. In a piece of code
    // it names nobody, and then Discord lists no mention.
    const mentions = Array.isArray(raw.mentions) ? raw.mentions : [];
    const named = mentions.some((one) => record(one)?.id === me) && mark.test(content);
    const thread = THREADS.has(raw.channel_type) && { thread: true as const };
    return snowflake(guild_id) && named
      ? { id, user, channel, server: guild_id, ...thread, text, files, ...quoted }
      : null;
  }
  if (raw.channel_type !== undefined && raw.channel_type !== DIRECT) return null;
  const direct = { id, user, channel, server: null };
  const [snapshot] = Array.isArray(raw.message_snapshots) ? raw.message_snapshots : [];
  const other =
    record(raw.message_reference)?.type === FORWARD && record(record(snapshot)?.message);
  if (!other) return { ...direct, text, files, ...quoted };
  const words = typeof other.content === "string" ? other.content : "";
  return { ...direct, text: words, files: filesOf(other.attachments), forwarded: true };
}
