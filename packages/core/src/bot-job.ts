// A bot's job (#1444): what the person said it is for, in a sentence or two, kept where every
// fresh chat of the bot reads it. On OpenClaw 2026.10.6 and 2026.11.12 alike, that is the top of
// the bot's `AGENTS.md`, under the heading the gateway itself writes there for a bot made with a
// purpose (`# Agent purpose`, `publishAgentInstructions`). `AGENTS.md` is the one file the gateway
// gives every kind of run: main conversations, tasks, routines and the helpers a bot starts.
//
// The job goes just below Clawtrate's guides section, which stays first (guides.ts), or at the top
// when there is none. It is the person's text, kept as text: bounded, cleaned of control and
// direction characters, made one paragraph, and never run or read as anything but words.

import { changeGuideFile, findSection, GUIDES_FILE } from "./guides.ts";

/** The most a job holds, in characters (code points): a sentence or two, with room to spare. */
export const MAX_BOT_JOB_CHARS = 400;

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

const HEADING = /^# Agent purpose[ \t]*$/m;
/** A line that ends the job: a heading or an HTML comment, such as a section's marker. */
const STOP = /^[ \t]{0,3}(#|<!--)/;

/**
 * The job a bot's `AGENTS.md` holds: the text under its first `# Agent purpose` heading, up to the
 * next heading or HTML comment, made one paragraph. Null when there is no such heading, or nothing
 * under it.
 */
export function jobOf(file: string): string | null {
  const heading = HEADING.exec(file);
  if (!heading) return null;
  const lines: string[] = [];
  for (const line of file.slice(heading.index + heading[0].length).split(/\r?\n/)) {
    if (STOP.test(line)) break;
    lines.push(line);
  }
  const text = lines.join(" ").replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

/**
 * The file with `job` (already cleaned) as its job: the text under an existing heading replaced,
 * nothing else changed; else the heading and the job added below Clawtrate's guides section when
 * the file opens with it, or at the top (after a byte-order mark) when it doesn't.
 */
export function withJob(file: string, job: string): string {
  const block = `${JOB_HEADING}\n\n${job}\n`;
  const heading = HEADING.exec(file);
  if (heading) {
    const next = new RegExp(STOP.source, "gm");
    next.lastIndex = heading.index + heading[0].length;
    const end = next.exec(file)?.index ?? file.length;
    const tail = file.slice(end).replace(/^(\r?\n)+/, "");
    return `${file.slice(0, heading.index)}${block}${tail === "" ? "" : `\n${tail}`}`;
  }
  const found = findSection(file);
  const at =
    (found.kind === "ours" || (found.kind === "changed" && found.top)) && found.start <= 1
      ? found.end
      : file.startsWith("\uFEFF")
        ? 1
        : 0;
  const before = file.slice(0, at);
  const after = file.slice(at).replace(/^(\r?\n)+/, "");
  const gap = before === "" || before === "\uFEFF" ? "" : "\n";
  return `${before}${gap}${block}${after === "" ? "" : `\n${after}`}`;
}

type Request = (method: string, params: unknown) => Promise<unknown>;

/**
 * Write `job` into the bot's `AGENTS.md`, read now and held to the hash read (`changeGuideFile`),
 * then read back: it counts as saved only when the file read again holds that job. A missing file,
 * one that isn't plain text and a read-back that differs are refused in plain words.
 */
export async function writeJob(request: Request, botId: string, text: string): Promise<string> {
  const job = cleanJob(text);
  if (job === "") throw new Error(NEEDS_A_JOB);
  const { missing } = await changeGuideFile(request, botId, (file) => withJob(file, job));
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
