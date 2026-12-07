// A bot's name written to the gateway (#1646): its IDENTITY.md first, then its settings, each
// only where it differs, each held to what was just read. `agents.update` isn't used: it merges
// the whole configured identity (name, theme, emoji, picture) into the file and writes it with no
// precondition, CRLF made LF, so a bot's own Theme, Emoji or Avatar there were lost on a rename.
//
// The file: `agents.files.get` for exactly IDENTITY.md, its bytes kept whole. Only the value of
// its Name line changes (`withName`), the line's emphasis, the byte-order mark, the newline style
// and whether the file ends in one kept; with no Name line, one is added. Saved with
// `agents.files.set` and `expectedHash` from that read (`expectedMissing` only when the gateway
// said the file is missing): the gateway compares the hash and writes in two steps, inside its
// own queue of file saves, so a writer outside that queue (a bot's own edit tool, a shell) can
// still land between them and be overwritten. That is the guarantee, and no more.
//
// The settings: `config.patch` of only `name` and `identity.name` under the bot's existing entry,
// with the `baseHash` read before the file was: a settings change since, anywhere, refuses it.
// Nothing here couples the two writes: a file written and settings refused is said as it is.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { asRecord } from "./mapping.ts";

export const IDENTITY_FILE = "IDENTITY.md";

/** The placeholder values the gateway ignores on a line (both versions, `identity-file.ts`). */
const GATEWAY_PLACEHOLDERS = new Set([
  "not set yet",
  "pick something you like",
  "ai? robot? familiar? ghost in the machine? something weirder?",
  "how do you come across? sharp? warm? chaotic? calm?",
  "your signature - pick one that feels right",
  "workspace-relative path, http(s) url, or data uri",
]);
/** Labels the gateway reads as identity fields: a new Name line goes after the last of them. */
const IDENTITY_LABELS = new Set(["name", "creature", "vibe", "theme", "emoji", "avatar"]);
const MARKS = /^[*_`\s]+|[*_`\s]+$/g;

/** A line's label as the gateway reads it (`parseIdentityLine`), or null with no colon. */
function labelOf(line: string): string | null {
  const cleaned = line.trim().replace(/^\s*-\s*/, "");
  const colon = cleaned.indexOf(":");
  return colon === -1 ? null : cleaned.slice(0, colon).replace(/[*_`]/g, "").trim().toLowerCase();
}

/** A line's value as the gateway keeps it, or null when it ignores it (empty, a placeholder). */
function valueOf(line: string): string | null {
  const value = line
    .slice(line.indexOf(":") + 1)
    .replace(MARKS, "")
    .trim();
  let bare = value;
  if (bare.startsWith("(") && bare.endsWith(")")) bare = bare.slice(1, -1).trim();
  bare = bare.replace(/[–—]/g, "-").replace(/\s+/g, " ").toLowerCase();
  return value && !GATEWAY_PLACEHOLDERS.has(bare) ? value : null;
}

/** The name the gateway reads from a file: its last Name line with a value. */
export function fileName(content: string): string | null {
  let found: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    if (labelOf(line) !== "name") continue;
    const value = valueOf(line);
    if (value !== null) found = value;
  }
  return found;
}

/**
 * `content` with its Name's value replaced by `name`, every other byte kept; with no Name line,
 * one added where the gateway adds one (after its last identity line, else after its first
 * heading). Refused, never rewritten, when it names a Name more than once (`duplicate`), or
 * when the result wouldn't read back as `name` (`unrepresentable`: a placeholder, say).
 */
export function withName(
  content: string,
  name: string,
): { content: string } | { refused: "duplicate" | "unrepresentable" } {
  // Lines and the break after each, as the gateway splits them (`\r?\n`): a lone CR stays inside.
  const parts = content.split(/(\r?\n)/);
  const lines: Array<{ text: string; end: string }> = [];
  for (let at = 0; at < parts.length; at += 2)
    lines.push({ text: parts[at]!, end: parts[at + 1] ?? "" });
  const named = lines.flatMap((line, at) => (labelOf(line.text) === "name" ? [at] : []));
  if (named.length > 1) return { refused: "duplicate" };
  if (named.length === 1) {
    const line = lines[named[0]!]!;
    const colon = line.text.indexOf(":");
    const value = line.text.slice(colon + 1);
    const lead = /^[*_`\s]*/.exec(value)![0];
    const rest = value.slice(lead.length);
    const trail = /[*_`\s]*$/.exec(rest)![0];
    const next =
      rest.length === 0
        ? // No value, only marks (`- **Name:**`): the name after them.
          `${value.replace(/\s+$/, "")} ${name}`
        : `${lead}${name}${trail}`;
    line.text = line.text.slice(0, colon + 1) + next;
  } else {
    const newline = /\r?\n/.exec(content)?.[0] ?? "\n";
    const last = lines.findLastIndex((line) => IDENTITY_LABELS.has(labelOf(line.text) ?? ""));
    let at = last + 1;
    if (last === -1) {
      const heading = lines.findIndex((line) => line.text.trim().startsWith("#"));
      at = heading === -1 ? 0 : heading + 1;
      if (heading !== -1) while (at < lines.length && lines[at]!.text.trim() === "") at += 1;
    }
    let text = `- **Name:** ${name}`;
    // The byte-order mark stays first.
    if (at === 0 && lines[0]!.text.startsWith("\uFEFF")) {
      lines[0]!.text = lines[0]!.text.slice(1);
      text = `\uFEFF${text}`;
    }
    if (content === "") lines.splice(0, 1, { text, end: newline });
    else if (at === lines.length) {
      // After the last line: it gets a break, and the new line ends as the file did.
      lines[at - 1]!.end = newline;
      lines.push({ text, end: "" });
    } else lines.splice(at, 0, { text, end: newline });
  }
  const next = lines.map((line) => line.text + line.end).join("");
  return fileName(next) === name ? { content: next } : { refused: "unrepresentable" };
}

/** Whether an error is the gateway refusing a file save because the file changed since its read. */
export const fileChanged = (error: unknown) =>
  asRecord(asRecord(error)?.details)?.type === "agent_file_conflict" ||
  (error instanceof Error &&
    /changed since it was read|workspace changed since/i.test(error.message));

/** Whether a refused settings patch was refused for its hash: the settings changed since. */
export const settingsChanged = (error: unknown) =>
  error instanceof Error && /config changed since last load/i.test(error.message);

/** A bot's entry in the settings as `config.get` answers it: its key, the hash and its names. */
export function settingsEntry(answer: unknown, botId: string) {
  const read = asRecord(answer);
  const hash = typeof read?.hash === "string" && read.hash !== "" ? read.hash : null;
  const entries = asRecord(asRecord(asRecord(read?.config)?.agents)?.entries) ?? {};
  // The gateway takes a bot's id in any case (`normalizeAgentId`).
  const key = Object.keys(entries).find((each) => each.toLowerCase() === botId.toLowerCase());
  const entry = key === undefined ? null : asRecord(entries[key]);
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    hash,
    // An entry that isn't a map (a list, a string such as "inherit") is no entry: a merge patch
    // under it would replace the whole value, so neither the rename nor the picture writes there.
    key: entry === null ? null : key!,
    name: text(entry?.name),
    identityName: text(asRecord(entry?.identity)?.name),
    avatar: text(asRecord(entry?.identity)?.avatar),
  };
}

/**
 * A `config.patch` of one bot's existing entry, `agents.entries.<key>`, holding only `fields`:
 * the rename's and the picture's settings write, each sent with the `baseHash` of its read.
 */
export function entryPatch(key: string, fields: Record<string, unknown>): string {
  return JSON.stringify({ agents: { entries: { [key]: fields } } });
}

/** IDENTITY.md as `agents.files.get` answered it, its text checked against the gateway's hash. */
export type FileRead =
  | { kind: "missing"; workspace: string | null }
  | { kind: "file"; content: string; hash: string; workspace: string | null }
  | { kind: "unreadable" };

export function fileRead(answer: unknown): FileRead {
  const read = asRecord(answer);
  const file = asRecord(read?.file);
  const workspace = typeof read?.workspace === "string" ? read.workspace : null;
  if (file?.missing === true) return { kind: "missing", workspace };
  const content = typeof file?.content === "string" ? file.content : null;
  const hash =
    typeof file?.hash === "string" && /^[0-9a-f]{64}$/i.test(file.hash)
      ? file.hash.toLowerCase()
      : null;
  // A local read decodes invalid UTF-8 as replacement characters: its text wouldn't hash back to
  // the bytes on disk, and saving it would change bytes outside the Name.
  if (content === null || hash === null || sha256Hex(utf8Bytes(content)) !== hash)
    return { kind: "unreadable" };
  return { kind: "file", content, hash, workspace };
}

export type NameWriteContext = {
  request: (method: string, params: unknown) => Promise<unknown>;
  /** Whether a write may go now: the same connection, authority, the claim, the bot as read. */
  mayWrite: () => boolean;
  /** Whether an error is the gateway's own refusal, so nothing was written. */
  certainRefusal: (error: unknown) => boolean;
  /** The gateway takes `expectedWorkspace` on a file save (OpenClaw 2026.11.10 and later). */
  expectedWorkspace: () => boolean;
  /** Take one of the client's file reads, or null when they are all in use. */
  takeRead: () => (() => void) | null;
  /**
   * The file step is done before the settings: `written` here, or (false) the file already had
   * the name and only the settings are written.
   */
  filed: (written: boolean) => Promise<void>;
};

/** Why nothing was written. */
export type NameWriteRefusal =
  | "no-entry"
  | "no-revision"
  | "busy"
  | "unreadable"
  | "duplicate"
  | "unrepresentable"
  | "file-changed"
  | "not-file-name"
  | "settings-changed"
  | "refused";

export type NameWriteResult =
  /** Both are the name now, as far as the answers say. */
  | { kind: "written"; fileWritten: boolean }
  /** Nothing sent: the connection, authority or claim changed before the first write. */
  | { kind: "unsent" }
  /** Nothing written, for `reason`; `error` is the gateway's refusal, when it was one. */
  | { kind: "refused"; reason: NameWriteRefusal; error?: unknown }
  /** The file has the name (written here), the settings don't: refused, or not sent. */
  | { kind: "partial"; reason: "settings-changed" | "refused" | "stopped"; error?: unknown }
  /** A write's answer was lost: it may have landed. */
  | { kind: "unknown"; step: "file" | "settings"; error: unknown };

/**
 * Write `name` for `botId`: read the settings and the file, save the file's Name when it differs,
 * then the two name fields of the settings, each held to its read. Whether the file already names
 * it is `named`'s to say, given the name the gateway reads there. `heldToFile`: only while the
 * file already names it (a bot that wrote its own name), so the file is never written.
 * Throws only before anything was written.
 */
export async function writeName(
  ctx: NameWriteContext,
  botId: string,
  name: string,
  named: (raw: string | null) => boolean,
  heldToFile: boolean,
): Promise<NameWriteResult> {
  if (!ctx.mayWrite()) return { kind: "unsent" };
  const settings = settingsEntry(await ctx.request("config.get", {}), botId);
  // A bot the settings don't hold (an implicit one) gets no entry from a rename.
  if (settings.key === null) return { kind: "refused", reason: "no-entry" };
  if (settings.hash === null) return { kind: "refused", reason: "no-revision" };
  const release = ctx.takeRead();
  if (!release) return { kind: "refused", reason: "busy" };
  let read: FileRead;
  try {
    read = fileRead(await ctx.request("agents.files.get", { agentId: botId, name: IDENTITY_FILE }));
  } finally {
    release();
  }
  if (read.kind === "unreadable") return { kind: "refused", reason: "unreadable" };
  const current = read.kind === "file" ? read.content : "";
  let fileWritten = false;
  if (!named(fileName(current))) {
    if (heldToFile) return { kind: "refused", reason: "not-file-name" };
    const next = withName(current, name);
    if ("refused" in next) return { kind: "refused", reason: next.refused };
    if (!ctx.mayWrite()) return { kind: "unsent" };
    try {
      await ctx.request("agents.files.set", {
        agentId: botId,
        name: IDENTITY_FILE,
        content: next.content,
        ...(read.kind === "missing" ? { expectedMissing: true } : { expectedHash: read.hash }),
        ...(ctx.expectedWorkspace() && read.workspace !== null
          ? { expectedWorkspace: read.workspace }
          : {}),
      });
    } catch (error) {
      if (fileChanged(error)) return { kind: "refused", reason: "file-changed", error };
      if (ctx.certainRefusal(error)) return { kind: "refused", reason: "refused", error };
      return { kind: "unknown", step: "file", error };
    }
    fileWritten = true;
  }
  await ctx.filed(fileWritten);
  const unsent = (reason: "settings-changed" | "refused" | "stopped", error?: unknown) =>
    fileWritten
      ? ({ kind: "partial", reason, error } as const)
      : reason === "stopped"
        ? ({ kind: "unsent" } as const)
        : ({ kind: "refused", reason, error } as const);
  if (!ctx.mayWrite()) return unsent("stopped");
  try {
    await ctx.request("config.patch", {
      raw: entryPatch(settings.key, { name, identity: { name } }),
      baseHash: settings.hash,
    });
  } catch (error) {
    if (settingsChanged(error)) return unsent("settings-changed", error);
    if (ctx.certainRefusal(error)) return unsent("refused", error);
    // Timed out, lost, or saved but not applied (`UNAVAILABLE` with `persistedConfig`).
    return { kind: "unknown", step: "settings", error };
  }
  return { kind: "written", fileWritten };
}
