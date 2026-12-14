// A bot's job (#1444): what the person said it is for, in a sentence or two, kept where every
// fresh chat of the bot reads it. On OpenClaw 2026.10.6 and 2026.11.12 alike, that is the top of
// the bot's `AGENTS.md`, under the heading the gateway itself writes there for a bot made with a
// purpose (`# Agent purpose`, `publishAgentInstructions`). `AGENTS.md` is the one file the gateway
// gives every kind of run: main conversations, tasks, routines and the helpers a bot starts.
//
// The job goes just below Clawtrate's guides section, which stays first (guides.ts), or at the top
// when there is none. It is the person's text, kept as text: bounded, cleaned of control and
// direction characters, made one paragraph, and never run or read as anything but words.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { changeGuideFile, findSection, GUIDES_FILE } from "./guides.ts";

/** The most a job holds, in characters (code points): a sentence or two, with room to spare. */
export const MAX_BOT_JOB_CHARS = 400;

/** What the job field opened with, including any text the phone masks. */
export function jobDigest(job: string | null): string | null {
  return job === null ? null : sha256Hex(utf8Bytes(job));
}

export const JOB_CHANGED = "The saved job changed. Open it again to edit the new version.";

/** The heading the gateway writes a bot's purpose under, which Clawtrate reads and writes too. */
export const JOB_HEADING = "# Agent purpose";

/** What a job can't be without: New bot and Settings say it. */
export const NEEDS_A_JOB = "Say what it's for.";

// Control characters (C0, DEL and C1, line breaks and tabs among them) and the characters that
// change a line's direction or hide in it: each becomes a space, so words never run together.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/**
 * The job as it is kept: unsafe characters made spaces, spaces collapsed, the ends trimmed, a
 * leading `#` taken off (it would make the job a heading) and an HTML comment's opening broken
 * (it would hide the rest), cut to `MAX_BOT_JOB_CHARS`. Empty when nothing is left.
 */
export function cleanJob(text: string): string {
  const plain = text
    .replace(UNSAFE, " ")
    .replace(/\s+/g, " ")
    .replace(/<!--/g, "< !--")
    .trim()
    .replace(/^#+\s*/, "");
  return Array.from(plain).slice(0, MAX_BOT_JOB_CHARS).join("").trim();
}

/**
 * An engine personality the short job field can't round-trip. A person can still
 * edit the document through Instructions, held to the full file's hash.
 */
export const isJobDocument = (job: string | null): boolean =>
  job !== null &&
  job.trim() !== "" &&
  (job.length > MAX_BOT_JOB_CHARS * 2 || cleanJob(job) !== job);

export const EDIT_PERSONALITY = "Open Personality in Instructions to change this job.";

/** The heading's line, after a byte-order mark when the file opens with one; any line end. */
const HEADING = /^(\uFEFF?)# Agent purpose[ \t]*(?=\r?$)/m;
/** A line that ends the job: a heading or an HTML comment, such as a section's marker. */
const STOP = /^[ \t]{0,3}(#|<!--)/;

/**
 * Where a bot's job is in its `AGENTS.md`: the first `# Agent purpose` heading, and under it the
 * job, which is the section's first paragraph and nothing more. A paragraph is the run of
 * non-blank lines after the heading (blank lines before it are skipped), ended by a blank line, a
 * heading, an HTML comment or the file's end. Every other line is the bot's own and is never read
 * or written as its job. This is the one place that says where the job is: everything that reads
 * or writes it, Settings, New bot, Duplicate and Add Bot, goes through `jobOf` and `withJob`.
 */
export type JobPlace = {
  /** Where the heading's line starts, and where it ends, before its line break. */
  heading: number;
  headingEnd: number;
  /**
   * The job: from its first character to the end of its last line, before that line's break.
   * Null when the section holds no paragraph (the file ends, or a heading or a comment comes first).
   */
  paragraph: { start: number; end: number } | null;
};

/** Where the line starting at `from` ends, before its line break. */
const lineEnd = (file: string, from: number) => {
  const at = file.indexOf("\n", from);
  if (at === -1) return file.length;
  return at > from && file[at - 1] === "\r" ? at - 1 : at;
};
/** Where the line after the one ending at `end` starts; null at the file's end. */
const nextLine = (file: string, end: number) =>
  file.startsWith("\r\n", end) ? end + 2 : file[end] === "\n" ? end + 1 : null;

/** Where the job is in `file`; null when it has no `# Agent purpose` heading. */
export function jobPlace(file: string): JobPlace | null {
  const found = HEADING.exec(file);
  if (!found) return null;
  const heading = found.index + found[1]!.length;
  const headingEnd = found.index + found[0].length;
  let paragraph: { start: number; end: number } | null = null;
  for (let at = nextLine(file, headingEnd); at !== null;) {
    const end = lineEnd(file, at);
    const line = file.slice(at, end);
    const blank = line.trim() === "";
    if (paragraph === null) {
      if (!blank) {
        if (STOP.test(line)) break;
        paragraph = { start: at, end };
      }
    } else if (blank || STOP.test(line)) break;
    else paragraph.end = end;
    at = nextLine(file, end);
  }
  return { heading, headingEnd, paragraph };
}

/**
 * The job a bot's `AGENTS.md` holds: the first paragraph under its `# Agent purpose` heading
 * (`jobPlace`), made one line. Null when there is no such heading, or no paragraph under it.
 */
export function jobOf(file: string): string | null {
  const paragraph = jobPlace(file)?.paragraph;
  if (!paragraph) return null;
  const text = file.slice(paragraph.start, paragraph.end).replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

/**
 * The file with `job` (already cleaned) as its job (`jobPlace`), every other byte as it was. With
 * the heading: its first paragraph replaced, or the job put under it when it holds none. Without:
 * the heading, the job and a blank line added below Clawtrate's guides section when the file opens
 * with it, or at the top (after a byte-order mark) when it doesn't.
 */
export function withJob(file: string, job: string): string {
  const place = jobPlace(file);
  if (place?.paragraph)
    return `${file.slice(0, place.paragraph.start)}${job}${file.slice(place.paragraph.end)}`;
  const nl = file.includes("\r\n") ? "\r\n" : "\n";
  if (place)
    return `${file.slice(0, place.headingEnd)}${nl}${nl}${job}${nl}${file.slice(place.headingEnd)}`;
  const found = findSection(file);
  const at =
    (found.kind === "ours" || (found.kind === "changed" && found.top)) && found.start <= 1
      ? found.end
      : file.startsWith("\uFEFF")
        ? 1
        : 0;
  const before = file.slice(0, at);
  const after = file.slice(at);
  const gap = before === "" || before === "\uFEFF" ? "" : nl;
  // One blank line between the job and what follows, unless one is there already.
  const blank = after === "" || after.startsWith("\n") || after.startsWith("\r\n") ? "" : nl;
  return `${before}${gap}${JOB_HEADING}${nl}${nl}${job}${nl}${blank}${after}`;
}

type Request = (method: string, params: unknown) => Promise<unknown>;

/**
 * Write `job` into the bot's `AGENTS.md`, read now and held to the hash read (`changeGuideFile`),
 * then read back: it counts as saved only when the file read again holds that job. A missing file,
 * one that isn't plain text and a read-back that differs are refused in plain words.
 */
export async function writeJob(
  request: Request,
  botId: string,
  text: string,
  expected?: string | null,
): Promise<string> {
  const job = cleanJob(text);
  if (job === "") throw new Error(NEEDS_A_JOB);
  const { missing } = await changeGuideFile(request, botId, (file) => {
    if (expected !== undefined && jobDigest(jobOf(file)) !== expected) throw new Error(JOB_CHANGED);
    return withJob(file, job);
  });
  if (missing) throw new Error("The bot's instructions aren't there yet, so its job wasn't saved.");
  const read = (await request("agents.files.get", { agentId: botId, name: GUIDES_FILE })) as {
    file?: { content?: unknown };
  } | null;
  const content = read?.file?.content;
  if (typeof content !== "string" || jobOf(content) !== job)
    throw new Error("The gateway didn't keep the job as it was written.");
  return job;
}

/** The job a bot's `AGENTS.md` holds now, read from the gateway: null when it has none. */
export async function readJob(request: Request, botId: string): Promise<string | null> {
  const read = (await request("agents.files.get", { agentId: botId, name: GUIDES_FILE })) as {
    file?: { content?: unknown; missing?: unknown };
  } | null;
  const file = read?.file;
  if (!file) throw new Error("The gateway did not return the bot's instructions.");
  if (file.missing === true) return null;
  if (typeof file.content !== "string")
    throw new Error("The gateway did not return the bot's instructions.");
  return jobOf(file.content);
}

/**
 * The first message a bot made with New bot is sent, for the person, in its main conversation:
 * the job in the person's own words, and the ask to set itself up for it. It is shown as sent.
 */
export const setupMessage = (job: string) =>
  `What you're for: ${cleanJob(job)}\n\nPlease set yourself up for this. Say back in a few lines what you understood, ask me what you still need to know, and keep your job in your own files.`;
