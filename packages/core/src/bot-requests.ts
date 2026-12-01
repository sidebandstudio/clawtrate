// A bot makes a bot with the person (#1444). Asked for a new bot in its own main conversation, a
// bot asks its name and what it is for (the gateway's question cards), then writes a short block
// of its own, `NEW-BOT.md`, with its file tools: a name line and a job line, nothing else.
// Clawtrate takes the request only from that write as a step of the run it is judging, never
// from the file read at any other time, and makes the bot through New bot's create path, with the
// job, only when the person asked for it there (`judgeAsk`, the test a rename is held to) and
// every other rule holds. One bot a run. Undo removes exactly that bot, through the delete, while
// nobody has written to it.
//
// The block is a bot's text: bounded before it is read, parsed strictly, and only ever drawn as
// text. Nothing else is written to the gateway for it, and the file is left as the bot wrote it.

import { cleanJob, MAX_BOT_JOB_CHARS } from "./bot-job.ts";
import { canRemoveFolder, reviewOf, type BotDeleteRead, type DeleteRequest } from "./bot-delete.ts";
import {
  judgeAsk,
  MAX_BOT_NAME_CHARS,
  ownFile,
  plainName,
  type RunFacts,
  type RunStepFacts,
} from "./bot-names.ts";
import { asRecord } from "./mapping.ts";
import type { ClawtrateState } from "./types.ts";

/** The file a bot writes a request into, at the top of its own folder. */
export const NEW_BOT_FILE = "NEW-BOT.md";
/** The most of a request's text that is read at all: a name, a job and their labels fit. */
export const MAX_NEW_BOT_REQUEST_CHARS = 1_024;
/** The lines the Made line keeps here: the latest few, one per run. */
export const MAX_NEW_BOT_LINES = 4;
/** The runs whose request was judged, kept so none is acted on twice: the latest, by gateway. */
export const MAX_JUDGED_RUNS = 64;

/** Whether a run of this gateway's was judged already (`ClawtrateState.botRequestRuns`). */
export const judgedRun = (
  state: Pick<ClawtrateState, "botRequestRuns">,
  gatewayId: string | null,
  run: string,
): boolean =>
  (state.botRequestRuns ?? []).some((each) => each.gatewayId === gatewayId && each.run === run);

export type NewBotRequest = { name: string; job: string };

/**
 * A request's text read strictly: exactly a `Name:` line and then a `Job:` line, each with a
 * value, and nothing else but one line break at the end. The name is held to New bot's own bound
 * and cleaned as a bot's name is; the job through `cleanJob`. Anything else is no request.
 */
export function parseNewBotRequest(content: unknown): NewBotRequest | null {
  if (typeof content !== "string" || content.length > MAX_NEW_BOT_REQUEST_CHARS) return null;
  const lines = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (lines.length !== 2) return null;
  const name = /^Name: (.+)$/.exec(lines[0]!)?.[1];
  const job = /^Job: (.+)$/.exec(lines[1]!)?.[1];
  if (name === undefined || job === undefined) return null;
  const plain = plainName(name);
  if (plain === null || Array.from(name.trim()).length > MAX_BOT_NAME_CHARS) return null;
  if (Array.from(job.trim()).length > MAX_BOT_JOB_CHARS) return null;
  const cleaned = cleanJob(job);
  return cleaned === "" ? null : { name: plain, job: cleaned };
}

/**
 * A run's writes of `NEW-BOT.md`, in order: each a whole-file `write` that succeeded, with the
 * request its content holds, or null when it holds none. An edit or a patch of the file is never
 * a request: only a write gives the whole block.
 */
export function newBotWrites(
  steps: readonly RunStepFacts[],
): { index: number; request: NewBotRequest | null }[] {
  const writes: { index: number; request: NewBotRequest | null }[] = [];
  steps.forEach((step, index) => {
    if (!step.ok || step.toolName === null) return;
    if (!["write", "edit", "apply_patch"].includes(step.toolName)) return;
    if (!ownFile(step.toolName, step.args, NEW_BOT_FILE)) return;
    if (step.toolName !== "write" || (step.args?.length ?? 0) > MAX_NEW_BOT_REQUEST_CHARS * 2) {
      writes.push({ index, request: null });
      return;
    }
    let args: Record<string, unknown> | null;
    try {
      args = asRecord(JSON.parse(step.args ?? "null"));
    } catch {
      args = null;
    }
    writes.push({ index, request: parseNewBotRequest(args?.content) });
  });
  return writes;
}

/** Why a request made nothing. */
export type NewBotRefusal =
  /**
   * The run wasn't started by the person's own message sent from this app, in the writer's own
   * main conversation: a task, a routine, a helper or another bot's conversation.
   */
  | "not-asked"
  /** Something from outside was read before the request was written. */
  | "outside"
  /** This app's connection hasn't full control of the gateway. */
  | "no-control"
  /** The gateway has no default model to give the new bot. */
  | "no-model"
  /** The gateway's accounts couldn't be read, so its default model isn't known. */
  | "unread"
  /** The gateway refused to make it. */
  | "refused";

/** One line in the Main Bot's conversation: a bot made, or why none was. */
export type NewBotLine = {
  /** The bot that asked, whose main conversation shows the line. */
  botId: string;
  /** The run whose write it was. */
  run: string;
  stamp: { gatewayId: string | null; target: number };
  status: "making" | "made" | "refused" | "undoing" | "undone";
  /** The name asked for, as cleaned. */
  name: string;
  /** The job asked for, as cleaned (`cleanJob`): Open offers to ask the new bot with it. */
  job: string;
  /** The bot made: its id and the gateway's creation record, which Undo is held to. */
  made: string | null;
  createdAt: number | null;
  reason: NewBotRefusal | null;
  /** Words to say after the line: the gateway's refusal, or why Undo didn't go. */
  error: string | null;
  /**
   * The create made the bot's folder: right after it, the folder held only the starting files a
   * new workspace gets, `BOOTSTRAP.md` among them (`folderMadeByCreate`). Only then does Undo ask
   * for the folder's files to go; otherwise they stay where they are.
   */
  folderMade: boolean;
  /** Undo is no longer offered: the bot was written to, or it isn't the bot made here. */
  stays: boolean;
  /** After Undo: the folder's files were left where they were. */
  filesKept: boolean;
};

/**
 * The starting files OpenClaw gives a new workspace (2026.10.6 and 2026.11.12), and what it keeps
 * beside them there (`.git` when git is installed, its own `.openclaw`). `BOOTSTRAP.md` is seeded
 * only into a brand-new workspace (`docs/research/bot-self-management.md`, R13 and R35).
 */
const STARTING_FILES = [
  "AGENTS.md",
  "SOUL.md",
  "TOOLS.md",
  "IDENTITY.md",
  "USER.md",
  "HEARTBEAT.md",
  "BOOTSTRAP.md",
  ".git",
  ".openclaw",
];

/**
 * Whether the create made the bot's folder, from the folder's whole listing read right after it:
 * `BOOTSTRAP.md` is there, and nothing but the starting files is. Null (not read, or not whole) is
 * not proof.
 */
export function folderMadeByCreate(names: readonly string[] | null): boolean {
  return (
    names !== null &&
    names.includes("BOOTSTRAP.md") &&
    names.every((name) => STARTING_FILES.includes(name))
  );
}

/**
 * What a run's request comes to, or null when the run has none (no write of the file, or one
 * whose text isn't a request: nothing is said of it). Only the run's first write counts: one bot
 * a run, and a later block in the same run makes nothing more.
 */
export function judgeNewBot(input: {
  steps: readonly RunStepFacts[];
  /** What this device knows of the run (`BotNames.factsOf`); null when it can't be judged. */
  facts: RunFacts | null;
  /** The run is in the writer's own main conversation, the bot whose folder it wrote in. */
  own: boolean;
  /** This app's connection has full control of the gateway. */
  control: boolean;
}):
  | { kind: "make"; request: NewBotRequest }
  | { kind: "refused"; reason: NewBotRefusal; request: NewBotRequest }
  | null {
  // With facts, the steps they were read with: the write is found where the outside reads are.
  const first = newBotWrites(input.facts?.steps ?? input.steps)[0];
  if (!first?.request) return null;
  const { request } = first;
  if (!input.own) return { kind: "refused", reason: "not-asked", request };
  if (!input.facts || input.facts.steps === null)
    return { kind: "refused", reason: "not-asked", request };
  const { asked, source } = judgeAsk(input.facts, first.index);
  if (!asked) return { kind: "refused", reason: source ? "outside" : "not-asked", request };
  if (!input.control) return { kind: "refused", reason: "no-control", request };
  return { kind: "make", request };
}

/** The line's words, as the conversation shows them. */
export function newBotLineWords(line: NewBotLine): string {
  switch (line.status) {
    case "making":
      return `Making ${line.name}…`;
    case "made":
      return `Made ${line.name}`;
    case "undoing":
      return `Removing ${line.name}…`;
    case "undone":
      return line.filesKept
        ? `${line.name} was removed. Its files were left where they were.`
        : `${line.name} was removed.`;
    default:
      switch (line.reason) {
        case "outside":
          return `No bot was made: it was asked after reading something from outside this conversation.`;
        case "no-control":
          return "No bot was made: this device doesn't have full control of the gateway.";
        case "no-model":
          return "No bot was made: the gateway has no default model to give it.";
        case "unread":
          return "No bot was made: Clawtrate couldn't read the gateway's models. Ask again in a moment.";
        case "refused":
          return `Couldn't make ${line.name}.`;
        default:
          return "No bot was made: only a message you send here can ask for one.";
      }
  }
}

/**
 * Whether anybody has written to a bot, as this device's state shows it: a task besides its main
 * conversation, or a message in its main conversation as last read here. The gateway's own
 * history is read again before Undo is sent (`ClawtrateClient.undoNewBot`).
 */
export function writtenTo(
  state: Pick<ClawtrateState, "tasksByBot" | "transcripts">,
  botId: string,
): boolean {
  const main = `agent:${botId}:main`;
  if ((state.tasksByBot[botId] ?? []).some((task) => task.key !== main)) return true;
  // Any conversation of the bot this device holds, with a message in it or one still being sent.
  return Object.entries(state.transcripts).some(
    ([key, transcript]) =>
      key.startsWith(`agent:${botId}:`) &&
      (transcript.items.length > 0 || transcript.outbox.length > 0),
  );
}

/** Whether a line offers Undo: a bot made, held to its creation record, nobody's written to it. */
export const undoOffered = (
  line: NewBotLine,
  state: Pick<ClawtrateState, "tasksByBot" | "transcripts">,
): boolean =>
  line.status === "made" &&
  line.made !== null &&
  line.createdAt !== null &&
  !line.stays &&
  !writtenTo(state, line.made);

/**
 * The delete Undo sends, or why it sends none: only the bot the line made (its id, and the
 * gateway's creation record as it was when it was made), never the gateway's own bot, only while
 * nobody has written to it, on the connection the line was made on. The folder's files go only
 * when the create made the folder, and the delete would take the folder whole.
 */
export function undoRequest(
  line: NewBotLine,
  read: BotDeleteRead,
  written: boolean,
): { request: DeleteRequest } | { error: string; stays: boolean } {
  if (line.status !== "made" || line.made === null || line.createdAt === null || line.stays)
    return { error: "That can no longer be undone.", stays: true };
  if (written) return { error: `${line.name} has been written to, so it stays.`, stays: true };
  if (read.botId !== line.made || read.main || read.createdAt !== line.createdAt)
    return { error: "This is no longer the bot made here, so it stays.", stays: true };
  return {
    request: {
      botId: line.made,
      stamp: line.stamp,
      deleteFiles: line.folderMade && canRemoveFolder(read),
      reviewed: reviewOf(read),
      typed: read.confirm.text,
    },
  };
}
