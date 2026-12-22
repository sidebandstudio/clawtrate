// The tools a bot changes its own settings with (#4094): its job, its instructions and Ask before
// changes, each with the write its settings make (`bots/own-settings.ts`), said in a line with Undo,
// then read back. `set_asking` turns asking on: for the engine's own tools at once, and for the
// program's own changes from the bot's next run. It never turns it off: only the person does, with
// its switch in the bot's settings.
import { z } from "zod";
import { BotError } from "../bots/files.ts";
import { readBotFile, writeBotFile } from "../bots/index.ts";
import {
  cleanJob,
  isJobDocument,
  jobOf,
  MAX_INSTRUCTIONS_BYTES,
  MAX_JOB_CHARS,
  SETTING_FILES,
  type OwnSetting,
} from "../bots/own-settings.ts";
import { isOffered } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

const NOT_READ = "Your settings could not be read. Nothing was changed.";
const NOT_SAVED = "Your settings could not be saved. Nothing was changed.";
const CHANGED_WHILE =
  "That setting changed while it was being saved. Nothing was changed. Try again.";
const NOT_RECORDED = "That change could not be recorded in the chat.";
const NOT_RECORDED_OR_READ =
  "That change could not be recorded in the chat, and your settings could not be read to check " +
  "what they hold now.";
const NOT_READY = "Your settings can't be changed now. Nothing was changed.";
const JOB_NOT_READ_BACK = "Your job was saved, but it could not be read back.";
const INSTRUCTIONS_NOT_READ_BACK = "Your instructions were saved, but they could not be read back.";

/** The bot is ready, on an agent this build offers: refused otherwise. */
function ready(context: ToolContext): void {
  const bot = context.record.view((state) => state.bot(context.botId));
  if (bot?.status !== "ready" || !isOffered(bot.agent)) refuse(NOT_READY);
}

function readFile(context: ToolContext, name: string) {
  try {
    return readBotFile(context.botsRoot, context.botId, name);
  } catch {
    return refuse(NOT_READ);
  }
}

/** The file read again after a save; undefined when it can't be, though the save was made. */
function readBack(context: ToolContext, name: string) {
  try {
    return readBotFile(context.botsRoot, context.botId, name);
  } catch {
    return undefined;
  }
}

/**
 * Writes the setting's file held to what was read, as Settings does, and keeps the change. When the
 * change can't be kept, the earlier text goes back while the file still holds what this wrote: no
 * file before comes back empty, as Undo leaves it. A file changed since is left as it is. When the
 * earlier text can't go back either, `holds` says what the file holds now.
 */
function writeSetting(
  context: ToolContext,
  setting: Exclude<OwnSetting, "asking">,
  read: { text: string; hash: string | null },
  text: string,
  holds: (now: { text: string; hash: string | null }) => string,
  job?: string,
): void {
  let hash: string;
  try {
    hash = writeBotFile(context.botsRoot, context.botId, SETTING_FILES[setting], text, read.hash);
  } catch (error) {
    if (error instanceof BotError && error.code === "changed") refuse(CHANGED_WHILE);
    return refuse(NOT_SAVED);
  }
  const { botId, taskId } = context;
  const before = read.hash === null ? null : read.text;
  const payload = {
    botId,
    taskId,
    setting,
    before,
    after: hash,
    ...(job === undefined ? {} : { job }),
  };
  try {
    if (context.commit("bot.setting.change", payload).receipt.status !== "refused") return;
  } catch {
    // Not kept: put back below.
  }
  try {
    writeBotFile(context.botsRoot, context.botId, SETTING_FILES[setting], read.text, hash);
  } catch (error) {
    if (error instanceof BotError && error.code === "changed") refuse(CHANGED_WHILE);
    const now = readBack(context, SETTING_FILES[setting]);
    refuse(now === undefined ? NOT_RECORDED_OR_READ : `${NOT_RECORDED} ${holds(now)}`);
  }
  refuse(NOT_SAVED);
}

/** What the job is, read back. */
const jobSaid = (now: { text: string; hash: string | null }): string => {
  const job = jobOf(now);
  return job === null ? "Your job is not set now." : `Your job is now: ${job}`;
};

export const setJob = defineTool({
  name: "set_job",
  description:
    "Changes your own job, what you are for, as the job field in your settings does. The task " +
    "shows a line saying you changed it, and the person can undo it. Returns your job as it is " +
    "saved now, read back after the change, or why nothing was changed.",
  input: {
    job: z
      .string()
      .max(MAX_JOB_CHARS * 4)
      .describe(
        `What you are for, in a sentence or two: plain text, at most ${MAX_JOB_CHARS} characters.`,
      ),
  },
  run({ job: given }, context) {
    ready(context);
    const job = cleanJob(given);
    if (job === "")
      return refuse("A job can't be empty. Say in a sentence or two what you are for.");
    const read = readFile(context, SETTING_FILES.job);
    const current = jobOf(read);
    if (isJobDocument(current)) {
      return refuse(
        "Your job is a longer personality, which only the person changes, in Personality in " +
          "your settings. Nothing was changed.",
      );
    }
    if (current === job) return `Your job is already: ${job}`;
    writeSetting(context, "job", read, `${job}\n`, jobSaid, job);
    const back = readBack(context, SETTING_FILES.job);
    return back === undefined ? JOB_NOT_READ_BACK : jobSaid(back);
  },
});

/** What the instructions hold, read back after `text` was given. */
const instructionsSaid = (now: { text: string }, text: string): string => {
  if (now.text !== text) {
    return "Your instructions now read differently from what you gave. Read your AGENTS.md.";
  }
  if (text === "") return "Your instructions are empty now.";
  const lines = text.replace(/\n$/, "").split("\n").length;
  return `Your instructions are saved: ${lines} ${lines === 1 ? "line" : "lines"}, as you gave them.`;
};

export const setInstructions = defineTool({
  name: "set_instructions",
  description:
    "Replaces your own instructions, your AGENTS.md, as the instructions editor in your settings " +
    "saves them: give the whole new text, not a part, or empty text to clear them. The task shows " +
    "a line saying you changed them, and the person can undo it. Returns how long they are once " +
    "saved, read back after the change, or why nothing was changed.",
  input: {
    text: z
      .string()
      .describe(
        `Your whole new instructions, as Markdown, at most ${MAX_INSTRUCTIONS_BYTES / 1024} KB; ` +
          "empty to clear them.",
      ),
  },
  run({ text: given }, context) {
    ready(context);
    // A byte order mark some editors put first is no part of the text, and a read leaves it out.
    const text = given.replace(/^\ufeff+/, "");
    if (Buffer.byteLength(text) > MAX_INSTRUCTIONS_BYTES) {
      return refuse("Those instructions are too long to save. Shorten them. Nothing was changed.");
    }
    const read = readFile(context, SETTING_FILES.instructions);
    // Empty instructions are none: no file is the same as an empty one.
    if (read.text === text && (read.hash !== null || text === "")) {
      return text === ""
        ? "Your instructions are already empty."
        : "Your instructions are already that text.";
    }
    writeSetting(context, "instructions", read, text, (now) => instructionsSaid(now, text));
    const now = readBack(context, SETTING_FILES.instructions);
    return now === undefined ? INSTRUCTIONS_NOT_READ_BACK : instructionsSaid(now, text);
  },
});

const askingNow = (context: ToolContext) =>
  context.record.view((state) => state.bot(context.botId)?.permissions);

export const setAsking = defineTool({
  name: "set_asking",
  description:
    "Turns your own Ask before changes on, as the switch in your settings does: then you ask the " +
    "person before you change anything or run a command that changes something. Clawtrate's own " +
    "changes ask from your next call. Your program's own changes and commands ask from your next " +
    "run; until then, ask the person with ask_question before you make one. Only the person can " +
    "turn it off, with its switch in your settings: with on set to false this changes nothing. " +
    "Returns whether it is on now, read back after the change, or why nothing was changed.",
  input: {
    on: z
      .boolean()
      .describe("true to turn Ask before changes on. Only the person can turn it off."),
  },
  run({ on }, context) {
    ready(context);
    if (!on) {
      if (askingNow(context) === "full") return "Ask before changes is already off.";
      return refuse(
        "Only the person can turn Ask before changes off, with its switch in your settings. " +
          "Nothing was changed.",
      );
    }
    const { botId, taskId } = context;
    // Turned on with its line in one commit, or refused, with the engine's words.
    const changed = context.commit("bot.setting.change", { botId, taskId, setting: "asking" });
    if (changed.receipt.status === "refused") return refuse(changed.receipt.error ?? NOT_SAVED);
    if (askingNow(context) !== "ask") return "Ask before changes is still off.";
    return changed.events.length === 0
      ? "Ask before changes is already on."
      : "Ask before changes is on. Clawtrate's own changes ask from your next call. Your program's " +
          "own changes and commands ask from your next run; until then, ask the person with " +
          "ask_question before you make one.";
  },
});
