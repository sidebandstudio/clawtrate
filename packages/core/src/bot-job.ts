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

/** The most a job holds, in characters (code points): a sentence or two, with room to spare. */
export const MAX_BOT_JOB_CHARS = 400;

/** What the job field opened with, including any text the phone masks. */
export function jobDigest(job: string | null): string | null {
  return job === null ? null : sha256Hex(utf8Bytes(job));
}

export const JOB_CHANGED = "The saved job changed. Open it again to edit the new version.";

/** Prompt for an empty job in Settings and bot commands. */
export const NEEDS_A_JOB = "Say what it's for.";
/** Under a job longer than a bot keeps: all of it stays in the field, and nothing is saved. */
export const JOB_TOO_LONG = `Keep the job to ${MAX_BOT_JOB_CHARS} characters.`;

// Control characters (C0, DEL and C1, line breaks and tabs among them) and the characters that
// change a line's direction or hide in it: each becomes a space, so words never run together.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

const plainJob = (text: string): string =>
  text
    .replace(UNSAFE, " ")
    .replace(/\s+/g, " ")
    .replace(/<!--/g, "< !--")
    .trim()
    .replace(/^#+\s*/, "");

/**
 * The job as it is kept: unsafe characters made spaces, spaces collapsed, the ends trimmed, a
 * leading `#` taken off (it would make the job a heading) and an HTML comment's opening broken
 * (it would hide the rest), cut to `MAX_BOT_JOB_CHARS`. Empty when nothing is left. What a person
 * typed is held to `jobProblem` first, so it is never cut.
 */
export const cleanJob = (text: string): string =>
  Array.from(plainJob(text)).slice(0, MAX_BOT_JOB_CHARS).join("").trim();

/** Why a job can't be kept as it was typed, or null. Its length is counted as it would be kept. */
export function jobProblem(text: string): string | null {
  const job = plainJob(text);
  if (job === "") return NEEDS_A_JOB;
  return Array.from(job).length > MAX_BOT_JOB_CHARS ? JOB_TOO_LONG : null;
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

/**
 * The first message a bot made with New bot is sent, for the person, in its main conversation:
 * the job in the person's own words, and the ask to set itself up for it. It is shown as sent.
 */
export const setupMessage = (job: string) =>
  `What you're for: ${cleanJob(job)}\n\nPlease set yourself up for this. Say back in a few lines what you understood, ask me what you still need to know, and keep your job in your own files.`;
