import type { Step } from "./runs.ts";
import type { ClawtrateState, ImportProduct } from "./types.ts";

export const MAX_MEMORY_BYTES = 256 * 1024;
/** The bridge carries the refusal as text, including when only the engine client is newer. */
export const MEMORY_FORMAT_UPDATE =
  "Update Clawtrate on your bots' machine to keep line breaks, spacing, links and formatting.";
export const ROOT_MEMORY = ["MEMORY.md", "USER.md"] as const;

export type MemoryFile = {
  path: string;
  hash: string | null;
  modifiedAt: number | null;
  /**
   * On the engine, the app it was brought over from (#6692), and `broughtAt` when, while it is as it
   * came: who wrote it there, and when, isn't known. An older engine never says so.
   */
  broughtFrom?: ImportProduct;
  broughtAt?: number;
};

export type MemoryDocument = MemoryFile & { content: string };

/** On the engine: where a memory item is kept, the person's profile, the bot's files or a task's notes. */
export type MemoryScope = "personal" | "bot" | "task";

/**
 * Where a reference a person gave a bot came from (#3857): a file of theirs, by its name, or text
 * they pasted.
 */
export type ReferenceOrigin = { kind: "file"; name: string } | { kind: "passage" };

/**
 * Who saved a memory item: the person, a bot in one of its turns, or nobody recorded ("earlier").
 * `from` names a Knowledge reference. `importedFile` names a local file the person picked
 * for its notes without giving the bot the file.
 */
export type MemorySource =
  | { by: "person"; from?: ReferenceOrigin; importedFile?: string }
  | { by: "bot"; botId: string; taskId: string; turnId: string | null }
  | { by: "earlier" };

/** One memory item as the engine lists it, with who saved it and when it last changed. */
export type MemoryEntry = {
  sharedWith?: string[];
  id: string;
  /**
   * This item in this version of its file, which reading its source and editing it name (#6382). An
   * older engine never sends one.
   */
  revision?: string;
  scope: MemoryScope;
  /** The task whose notes hold it, for scope `task`. */
  taskId?: string;
  /** In the notes of another person's chat, on an engine several people share: only they change it. */
  cantChange?: true;
  /**
   * The bot's memory is too long, and its next turn isn't given this item whole (#5363). An older
   * engine never says so.
   */
  leftOut?: true;
  /** Too large to forget from the app, as Undo couldn't bring it back (#6390). */
  tooLarge?: true;
  file: string;
  text: string;
  source: MemorySource;
  updatedAt: number;
  /**
   * The app it was brought over from, on an item "earlier" that came with an import (#6692):
   * `updatedAt` is then when it was brought over. Who wrote it there, and when, isn't known. An
   * older engine never says so.
   */
  broughtFrom?: ImportProduct;
  /**
   * The item's own for as long as it lives, whatever it reads, and never another's (#6687): what an
   * edit and a removal hold it to. An older engine sends none.
   */
  entryId?: string;
};
/**
 * On the engine: the item one call of `remember` saved, as it is now (#6687), `changed` when it reads
 * otherwise than when it was saved; `gone` once it was removed; `unknown` where the engine can't tell
 * which it is, as for a call from before it kept that. Never found by its words.
 */
export type RememberedEntry =
  | { state: "here"; entry: MemoryEntry; changed?: true }
  | { state: "gone" | "unknown" };
/**
 * On the engine, what `bot.references` answers (#3857): what a bot has of the references a person gave it.
 * Each file the person gave and hasn't taken back, with `missing` once it is gone from its
 * `references/`, can't be read, or isn't what they gave, and `imported` when it came with an
 * imported bot (#4289; an older engine never says so); its memory items saved from a reference;
 * and its own skills made from one, each from what is there now.
 */
export interface BotReferences {
  files: { name: string; size: number; addedAt: number; missing?: true; imported?: true }[];
  memory: {
    id: string;
    /** As listed with it (`MemoryEntry`): Remove takes this very item, and no other. */
    revision?: string;
    entryId?: string;
    scope: MemoryScope;
    taskId?: string;
    cantChange?: true;
    text: string;
    from: ReferenceOrigin;
    updatedAt: number;
  }[];
  steps: {
    name: string;
    description: string;
    from: ReferenceOrigin;
    addedAt: number;
    hash?: string;
    made?: string;
  }[];
}
/**
 * On the engine, a file the person gave the bot that a run read, by the name they gave it and when
 * they gave it (#3867): one given since under that name is another file.
 */
export type ReferenceRead = { name: string; addedAt: number };
/** On the engine, how a file the person gave and hasn't taken back stands now (`bot.references.check`). */
export type ReferenceNow = ReferenceRead & { now: "here" | "gone" | "changed" | "unread" };
/** How a file an answer read stands now: `unknown` until the engine says, or while it can't tell. */
export type FileReadState = "here" | "removed" | "changed" | "unknown";
/**
 * `now` is the engine's answer for the file's name: null when the person has no file of that name
 * given, undefined when it isn't known.
 */
export function fileReadState(
  read: ReferenceRead,
  now: ReferenceNow | null | undefined,
): FileReadState {
  if (now === undefined) return "unknown";
  if (now === null || now.now === "gone") return "removed";
  if (now.addedAt !== read.addedAt || now.now === "changed") return "changed";
  return now.now === "here" ? "here" : "unknown";
}
/** On the engine: a memory file it couldn't read, and why, as a sentence. */
export type MemoryUnread = { scope: MemoryScope; taskId?: string; file: string; reason: string };
/** On the engine: the items of the files it read, and those it couldn't. */
export type MemoryItems = {
  items: MemoryEntry[];
  unread: MemoryUnread[];
  importNotes?: true;
  shareTeams?: string[];
  missingShares?: { teamId: string; entryId: string }[];
};
/** On the engine: one item as its file holds it, without its list mark, and the revision it is of. */
export type MemoryItemSource = { text: string; revision: string };
/**
 * On the engine: a removed item as its file held it, and `undo`, with which that very text goes back
 * where it was (#6390). Held only while Undo is offered.
 */
export type MemoryCut = { undo: string; text: string };
export type MemoryList = { files: MemoryFile[]; notesError: string | null; truncated: boolean };

/**
 * On the engine, the item a bot's `forget` moved to its archive, as its row has it: what that
 * row's Undo names (`undoForgottenMemory`). Null for any other call, or one that failed.
 */
export function forgottenItem(
  step: Pick<Step, "engineTool" | "engineTitle" | "status" | "toolCallId"> | undefined,
  turnId: string | undefined,
  taskKey: string,
  state: Pick<ClawtrateState, "tasksByBot">,
): { botId: string; turnId: string; itemId: string; text: string } | null {
  if (step?.engineTool !== "forget" || step.status !== "done" || !step.engineTitle) return null;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === taskKey);
  if (task === undefined || turnId === undefined || !step.toolCallId) return null;
  return { botId: task.botId, turnId, itemId: step.toolCallId, text: step.engineTitle };
}

/** What Undo on a "Forgot" row says once the item is back. */
export const FORGOTTEN_PUT_BACK = "Put back.";

/**
 * On the engine: one item a bot's `replace_memory` replaced in place (`bot.memory.change`). `state`
 * is where the change stands: `done` while the very item the bot wrote is there, `undone`,
 * `changed` by a newer edit since, or `gone`. `current` is what the item reads now: `text` while it
 * holds it, `was.text` once undone, another text when it was changed since, null when it is gone.
 * `reaches`: the next turn of the task it was replaced in is given `current`, as the turn builds
 * its start text. `differs`, for a change that kept the item's words: what it changed in how the
 * file holds it, its link addresses, its other marks, or both; left out for a change of words.
 */
export type MemoryChange = {
  scope: MemoryScope;
  taskId?: string;
  file: string;
  was: { text: string; source: MemorySource; updatedAt: number };
  text: string;
  source: MemorySource;
  at: number;
  state: "done" | "undone" | "changed" | "gone";
  current: string | null;
  reaches: boolean;
  differs?: "link" | "formatting" | "both";
};

/**
 * On the engine, the item a bot's `replace_memory` replaced, by its row: its turn, its call's work
 * item and its title. What the receipt reads (`readMemoryChange`) and its Undo names
 * (`undoMemoryChange`). Null for any other call, or one that failed or changed nothing.
 */
export function replacedItem(
  step: Pick<Step, "engineTool" | "engineTitle" | "status" | "toolCallId"> | undefined,
  turnId: string | undefined,
  taskKey: string,
  state: Pick<ClawtrateState, "tasksByBot">,
): { botId: string; turnId: string; itemId: string; text: string } | null {
  if (step?.engineTool !== "replace_memory" || step.status !== "done" || !step.engineTitle)
    return null;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === taskKey);
  if (task === undefined || turnId === undefined || !step.toolCallId) return null;
  return { botId: task.botId, turnId, itemId: step.toolCallId, text: step.engineTitle };
}

/**
 * On the engine: one labelled piece of the text a bot's session opens with; the pieces, in order,
 * are that text. `frame` is Clawtrate's words around the memory, `left-out` the line that says what
 * the size limit left out, `cut` a memory file it left the rest of out.
 */
export type ContextPart = {
  kind: "instructions" | "job" | "frame" | "memory" | "team-notes" | "left-out" | "situation";
  text: string;
  scope?: MemoryScope;
  file?: string;
  cut?: boolean;
  /** Its size in bytes when `text` was shortened to fit the answer; the bot gets all of it. */
  fullSize?: number;
};

/** On the engine: what a bot gets when its next turn starts in a task (`task.context`). */
export type TurnContext = {
  taskId: string;
  parts: ContextPart[];
  /** The note ahead of the turn's message, with the date and time as it was read. */
  note: string;
  /** The files in its folder its agent program loads itself, with their bytes. */
  loads: { name: string; size: number }[];
  /** The skills the program said it loads at the bot's last turn; null before it said. */
  skills: { name: string; source: "bot" | "agent" }[] | null;
  /** For a task with no name yet: the text standing where its name goes, in `parts` and `note`. */
  placeholder?: string;
};
