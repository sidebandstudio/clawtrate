// A bot's instructions in its settings (F-040; bots.md section 25): its `AGENTS.md` (how it works)
// and `SOUL.md` (its personality), read with `agents.files.get` and saved one file at a time with
// `agents.files.set`, held to the hash that file was read with, or to its absence. Clawtrate's own
// guide section at the top of `AGENTS.md` (`guides.ts`) isn't the person's to edit: it stays out
// of the text shown and is written back in front of it as it was read. A file is the bot's and the
// person's text: it is only ever drawn as text, and one past `MAX_INSTRUCTION_EDIT_BYTES` is shown, not
// offered for editing, so no save can cut it. Nothing is kept here.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { utf8Length } from "./encoding.ts";
import { findSection } from "./guides.ts";
import { asRecord } from "./mapping.ts";
import { INSTRUCTION_FILES, type InstructionFile } from "./bot-profile.ts";

/** A file longer than this is shown cut, and not offered for editing. */
export const MAX_INSTRUCTION_EDIT_BYTES = 64 * 1024;
/** How much of a file too long to edit is shown. */
export const INSTRUCTION_PREVIEW_CHARS = 4_000;

/**
 * Plain words for instructions that exceed their save limit: no byte count, and a share worked out
 * from the real sizes.
 */
export function instructionsTooLong(bytes: number, limit: number): string {
  const cut = limit > 0 && bytes > limit ? (bytes - limit) / bytes : 0;
  const how =
    cut <= 0.05
      ? "Shorten them a little."
      : cut <= 0.12
        ? "Shorten them by about a tenth."
        : cut <= 0.22
          ? "Shorten them by about a fifth."
          : cut <= 0.29
            ? "Shorten them by about a quarter."
            : cut <= 0.4
              ? "Shorten them by about a third."
              : cut <= 0.58
                ? "Shorten them by about half."
                : cut <= 0.71
                  ? "Shorten them by about two thirds."
                  : cut <= 0.79
                    ? "Shorten them by about three quarters."
                    : cut <= 0.85
                      ? "Shorten them by about four fifths."
                      : "Shorten them by more than four fifths.";
  return `These instructions are too long to save. ${how}`;
}

/**
 * Plain words when saving `content` would exceed the edit limit (or, on a web host, one bridge
 * frame); null when it fits.
 */
export function instructionTooLongError(
  content: string,
  webFrame?: {
    botId: string;
    name: InstructionFile;
    expectedHash: string | null;
    stamp: { gatewayId: string | null; target: number };
    limit: number;
  },
): string | null {
  if (webFrame) {
    const frameBytes = utf8Length(
      JSON.stringify({
        type: "command",
        id: "999999",
        command: {
          type: "writeBotInstruction",
          botId: webFrame.botId,
          name: webFrame.name,
          content,
          expectedHash: webFrame.expectedHash,
          stamp: webFrame.stamp,
        },
      }),
    );
    if (frameBytes > webFrame.limit) return instructionsTooLong(frameBytes, webFrame.limit);
  }
  const bytes = utf8Length(content);
  if (bytes > MAX_INSTRUCTION_EDIT_BYTES)
    return instructionsTooLong(bytes, MAX_INSTRUCTION_EDIT_BYTES);
  return null;
}

/** One instruction file as read, with the part the person edits apart from Clawtrate's own. */
export type InstructionRead = {
  name: InstructionFile;
  /** The file doesn't exist yet: a save creates it, held to its absence. */
  missing: boolean;
  /** The SHA-256 of the whole file as read; null when it is missing. */
  hash: string | null;
  /** Clawtrate's guide section and the blank line after it, kept as read; "" when there is none. */
  guide: string;
  /** What the person sees and edits: the file without Clawtrate's section. */
  text: string;
  /** Past `MAX_INSTRUCTION_EDIT_BYTES`: `text` is its first part, and it isn't offered for editing. */
  tooLong: boolean;
  lines: number;
  updatedAt: number | null;
};

/** What saving one file came to, from the read that followed it. */
export type InstructionWrite =
  | { outcome: "written"; file: InstructionRead; at: number }
  /** Refused because the file changed since it was read: what the gateway has now. */
  | { outcome: "changed"; file: InstructionRead }
  /** No answer, or a read afterwards that failed: nothing is known. */
  | { outcome: "unknown"; error: string };

type Request = (method: string, params: unknown) => Promise<unknown>;

const isHash = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const lineCount = (text: string) =>
  text === "" ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length;

/** A line that starts like one of Clawtrate's markers, as `findSection` counts them. */
const MARKER_LINE = /^<!-- clawtrate:guides\b[^\n]*(?:\n|$)/gm;

/**
 * Split Clawtrate's own section off an `AGENTS.md`: only one intact at the top is Clawtrate's. It
 * is looked for in the file's first two marker lines and what lies between, so a marker the person
 * wrote further down stays theirs; with Windows line breaks on every line of it, it is read with
 * "\n" ones. It ends where `findSection` ends it, and is kept as its own bytes.
 */
function splitGuide(name: InstructionFile, content: string): { guide: string; text: string } {
  if (name !== "AGENTS.md") return { guide: "", text: content };
  // A leading byte-order mark stands before the first line, as `findSection` reads it.
  const bom = content.startsWith("\uFEFF") ? 1 : 0;
  const second = [...content.slice(bom).matchAll(MARKER_LINE)][1];
  if (!second) return { guide: "", text: content };
  const head = content.slice(0, bom + second.index + second[0].length);
  const crlf = /\r\n/.test(head) && !/(?:^|[^\r])\n/.test(head);
  const lf = crlf ? head.replaceAll("\r\n", "\n") : head;
  const found = findSection(lf);
  if (found.kind !== "ours") return { guide: "", text: content };
  // Back in the file's own line breaks: each "\n" before the end was "\r\n".
  const stop = crlf ? found.end + (lf.slice(0, found.end).match(/\n/g)?.length ?? 0) : found.end;
  // The blank line Clawtrate puts after it goes with it, so the text starts where the person's does.
  const gap = /^\r?\n/.exec(content.slice(stop))?.[0] ?? "";
  const end = stop + gap.length;
  return { guide: content.slice(0, end), text: content.slice(end) };
}

/** One file as `agents.files.get` answers it, for this bot and this file only. */
export function instructionOf(
  answer: unknown,
  botId: string,
  name: InstructionFile,
): InstructionRead {
  const read = asRecord(answer);
  const file = asRecord(read?.file);
  if (read?.agentId !== botId || file?.name !== name)
    throw new Error("The gateway answered for another bot or file.");
  const updatedAt = typeof file.updatedAtMs === "number" ? file.updatedAtMs : null;
  if (file.missing === true)
    return {
      name,
      missing: true,
      hash: null,
      guide: "",
      text: "",
      tooLong: false,
      lines: 0,
      updatedAt,
    };
  if (typeof file.content !== "string" || !isHash(file.hash))
    throw new Error("The gateway did not return the whole file.");
  const tooLong = utf8Length(file.content) > MAX_INSTRUCTION_EDIT_BYTES;
  const { guide, text } = tooLong
    ? { guide: "", text: file.content }
    : splitGuide(name, file.content);
  return {
    name,
    missing: false,
    hash: file.hash.toLowerCase(),
    guide,
    text: tooLong ? text.slice(0, INSTRUCTION_PREVIEW_CHARS) : text,
    tooLong,
    lines: lineCount(tooLong ? file.content : text),
    updatedAt,
  };
}

/** Both files of a bot, read now. */
export async function readInstructions(
  request: Request,
  botId: string,
): Promise<InstructionRead[]> {
  return Promise.all(
    INSTRUCTION_FILES.map(async (name) =>
      instructionOf(await request("agents.files.get", { agentId: botId, name }), botId, name),
    ),
  );
}

/**
 * The whole file a save sends: Clawtrate's section as it was read, then the person's text. A
 * section whose end marker has no line break after it gets one and a blank line, in its own kind
 * of line break, before text that would otherwise cost it the section, so the marker stays a line
 * of its own. Text the section is still read before, as the file had it, goes as it is.
 */
export function instructionContent(read: Pick<InstructionRead, "guide">, text: string): string {
  const joined = read.guide + text;
  if (read.guide === "" || text === "" || read.guide.endsWith("\n")) return joined;
  if (splitGuide("AGENTS.md", joined).guide.startsWith(read.guide)) return joined;
  const eol = read.guide.includes("\r\n") ? "\r\n" : "\n";
  return read.guide + eol + eol + text;
}

/** Whether a refusal is the gateway's "changed since it was read" (both versions' words). */
const changedSince = (error: unknown) =>
  error instanceof Error && /changed since it was read/i.test(error.message);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Save one file: `content` held to `expectedHash` (null: to the file's absence), then read back.
 * A refusal for a changed file answers what the gateway has now; any other refusal throws in the
 * gateway's words, with nothing written; a lost answer reads the file to see which it was.
 * `sameConnection` is checked as each request leaves and as each answer comes: it throws once the
 * connection is not the one the page's bot list was read on (`sent` once the save went), so
 * nothing more is sent and no answer after a change is taken as this one's.
 */
export async function writeInstruction(
  request: Request,
  botId: string,
  name: InstructionFile,
  content: string,
  expectedHash: string | null,
  options: {
    certainRefusal: (error: unknown) => boolean;
    now: () => number;
    sameConnection: (sent: boolean) => void;
  },
): Promise<InstructionWrite> {
  if (!INSTRUCTION_FILES.includes(name)) throw new Error("Unknown instruction file.");
  const contentBytes = utf8Length(content);
  if (contentBytes > MAX_INSTRUCTION_EDIT_BYTES)
    throw new Error(instructionsTooLong(contentBytes, MAX_INSTRUCTION_EDIT_BYTES));
  const sent = sha256Hex(utf8Bytes(content));
  const readNow = async () => {
    options.sameConnection(true);
    const answer = await request("agents.files.get", { agentId: botId, name });
    options.sameConnection(true);
    return instructionOf(answer, botId, name);
  };
  options.sameConnection(false);
  try {
    await request("agents.files.set", {
      agentId: botId,
      name,
      content,
      ...(expectedHash === null ? { expectedMissing: true } : { expectedHash }),
    });
  } catch (error) {
    if (changedSince(error)) {
      try {
        return { outcome: "changed", file: await readNow() };
      } catch (read) {
        return { outcome: "unknown", error: errorText(read) };
      }
    }
    if (options.certainRefusal(error)) throw error;
    // The answer was lost: the file as it is now says whether the save landed.
  }
  // An answer that came after a change of connection isn't this save's: it isn't known whether it
  // landed, and nothing more is sent.
  options.sameConnection(true);
  try {
    const file = await readNow();
    if (file.hash === sent) return { outcome: "written", file, at: options.now() };
    // As it was before: the save didn't land, and nothing says why.
    if (file.hash === expectedHash || (expectedHash === null && file.missing))
      return { outcome: "unknown", error: "The gateway didn't confirm the save." };
    // Another writer's version, or the save didn't land: shown as the gateway has it.
    return { outcome: "changed", file };
  } catch (error) {
    return { outcome: "unknown", error: errorText(error) };
  }
}
