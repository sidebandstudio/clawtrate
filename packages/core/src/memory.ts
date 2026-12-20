import { utf8Length } from "./encoding.ts";
import { asRecord } from "./mapping.ts";
import type { Step } from "./runs.ts";
import type { ClawtrateState } from "./types.ts";

export const MAX_MEMORY_BYTES = 256 * 1024;
export const ROOT_MEMORY = ["MEMORY.md", "USER.md"] as const;

export type MemoryFile = {
  path: string;
  hash: string | null;
  modifiedAt: number | null;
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
 * `from`: the reference the person saved it from, when they gave one.
 */
export type MemorySource =
  | { by: "person"; from?: ReferenceOrigin }
  | { by: "bot"; botId: string; taskId: string; turnId: string | null }
  | { by: "earlier" };

/** One memory item as the engine lists it, with who saved it and when it last changed. */
export type MemoryEntry = {
  id: string;
  scope: MemoryScope;
  /** The task whose notes hold it, for scope `task`. */
  taskId?: string;
  file: string;
  text: string;
  source: MemorySource;
  updatedAt: number;
};
/**
 * On the engine, what `bot.references` answers (#3857): what a bot has of the references a person gave it.
 * Each file the person gave and hasn't taken back, with `missing` once it is gone from its
 * `references/`, can't be read, or isn't what they gave; its memory items saved from a reference;
 * and its own skills made from one, each from what is there now.
 */
export interface BotReferences {
  files: { name: string; size: number; addedAt: number; missing?: true }[];
  memory: {
    id: string;
    scope: MemoryScope;
    taskId?: string;
    text: string;
    from: ReferenceOrigin;
    updatedAt: number;
  }[];
  steps: { name: string; description: string; from: ReferenceOrigin; addedAt: number }[];
}
/** On the engine: a memory file it couldn't read, and why, as a sentence. */
export type MemoryUnread = { scope: MemoryScope; taskId?: string; file: string; reason: string };
/** On the engine: the items of the files it read, and those it couldn't. */
export type MemoryItems = { items: MemoryEntry[]; unread: MemoryUnread[] };
export type MemoryList = { files: MemoryFile[]; notesError: string | null; truncated: boolean };

/**
 * On the engine, the item a bot's `forget` moved to its archive, as its row has it: what that
 * row's Undo names (`undoForgottenMemory`). Null for any other call, or one that failed.
 */
export function forgottenItem(
  step: Pick<Step, "engineTool" | "engineTitle" | "status"> | undefined,
  turnId: string | undefined,
  taskKey: string,
  state: Pick<ClawtrateState, "tasksByBot">,
): { botId: string; turnId: string; text: string } | null {
  if (step?.engineTool !== "forget" || step.status !== "done" || !step.engineTitle) return null;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === taskKey);
  if (task === undefined || turnId === undefined) return null;
  return { botId: task.botId, turnId, text: step.engineTitle };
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
  kind: "instructions" | "job" | "frame" | "memory" | "left-out" | "situation";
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

type Request = (method: string, params: unknown) => Promise<unknown>;

function metadata(value: unknown, path: string, date: unknown): MemoryFile {
  const file = asRecord(value);
  if (!file || typeof file.hash !== "string" || !/^[a-f0-9]{64}$/i.test(file.hash))
    throw new Error("The gateway did not return the file's revision.");
  return { path, hash: file.hash, modifiedAt: typeof date === "number" ? date : null };
}

export async function readMemory(
  request: Request,
  agentId: string,
  path: string,
): Promise<MemoryDocument> {
  const root = ROOT_MEMORY.some((name) => name === path);
  const response = asRecord(
    await (root
      ? request("agents.files.get", { agentId, name: path })
      : request("clawtrate-memory.read", { agentId, path })),
  );
  const file = root ? asRecord(response?.file) : response;
  const another = (value: unknown, asked: string) => typeof value === "string" && value !== asked;
  if (another(response?.agentId, agentId) || another(root ? file?.name : file?.path, path))
    throw new Error("The gateway returned another file.");
  if (root && file?.missing === true) return { path, hash: null, modifiedAt: null, content: "" };
  if (typeof file?.content !== "string") throw new Error("The gateway did not return the file.");
  if (utf8Length(file.content) > MAX_MEMORY_BYTES)
    throw new Error("This memory file is too large to open here.");
  return {
    ...metadata(file, path, root ? file.updatedAtMs : file.modifiedAt),
    content: file.content,
  };
}

export async function listMemory(request: Request, agentId: string): Promise<MemoryList> {
  const notes = await request("clawtrate-memory.list", { agentId }).catch((error: unknown) =>
    error instanceof Error ? error : new Error(String(error)),
  );
  if (notes instanceof Error) return { files: [], notesError: notes.message, truncated: false };
  const result = asRecord(notes);
  if (!Array.isArray(result?.files)) throw new Error("The gateway did not return the note list.");
  const files = result.files.slice(0, 256).map((value: unknown) => {
    const file = asRecord(value);
    if (
      typeof file?.path !== "string" ||
      !/^memory\/.+\.md$/i.test(file.path) ||
      file.path.length > 512
    )
      throw new Error("The gateway returned an invalid note path.");
    return metadata(file, file.path, file.modifiedAt);
  });
  return {
    files,
    notesError: null,
    truncated: result.truncated === true || result.files.length > 256,
  };
}

/**
 * Note writes wait on plugins/clawtrate-memory's recorded security review
 * (#41): until then the viewer offers none, while note reads and root file
 * edits stay.
 */
export const MEMORY_NOTES_WRITABLE = false;

export async function writeMemory(
  request: Request,
  agentId: string,
  path: string,
  gatewayId: string | null,
  expectedHash: string | null,
  content: string | null,
): Promise<void> {
  const root = ROOT_MEMORY.some((name) => name === path);
  if (!root && !MEMORY_NOTES_WRITABLE) throw new Error("Memory notes are read-only.");
  // A missing-file guard or matching hash is valid on two gateways at one
  // address, so ask the connected gateway who it is and hold the draft to it.
  const identity = asRecord(await request("gateway.identity.get", {}))?.deviceId;
  if (typeof identity !== "string" || identity === "" || identity !== gatewayId)
    throw new Error(
      "This draft came from a different gateway. Reopen the memory screen and save again.",
    );
  if (root) {
    if (content === null) throw new Error("Root memory files can only be edited.");
    const result = asRecord(
      await request("agents.files.set", {
        agentId,
        name: path,
        content,
        ...(expectedHash === null ? { expectedMissing: true } : { expectedHash }),
      }),
    );
    if (result?.ok !== true) throw new Error("The gateway did not confirm the save.");
  } else if (content === null) {
    const result = asRecord(
      await request("clawtrate-memory.delete", { agentId, path, expectedHash }),
    );
    if (result?.deleted !== true) throw new Error("The gateway did not confirm the deletion.");
  } else {
    const result = asRecord(
      await request("clawtrate-memory.write", { agentId, path, expectedHash, content }),
    );
    metadata(result, path, null);
  }
}
