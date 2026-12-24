import { z } from "zod";
import {
  forget,
  MEMORY_ITEM_MAX_CHARS,
  placeChange,
  remember,
  replace,
  type MemoryPlace,
} from "../memory/index.ts";
import { readIn, wordsCount, wordsMayManage, wordsMayUseProfile } from "../turns/speaker.ts";
import type { MemoryScope, MemorySource } from "../wire/frames.ts";
import { defineTool, refuse, type Tool, type ToolContext } from "./tool.ts";

const SCOPE = z
  .enum(["personal", "bot", "task"])
  .describe(
    "personal: the person's profile, for what is true of the person, which each of their bots " +
      "that uses it is given; bot: your own memory, MEMORY.md; task: notes for this task alone.",
  );

const SCOPE_ELSEWHERE = z
  .enum(["bot", "task"])
  .describe("bot: your own memory, MEMORY.md; task: notes for this task alone.");

const WHERE: Record<MemoryScope, string> = {
  personal: "the person's profile",
  bot: "your memory",
  task: "this task's notes",
};

const NOT_THEIR_MEMORY =
  "Not everything said in this task is known to be from someone who can change your memory, so you may not change it here. Notes for this task alone still work: use the scope task.";
const NOT_THEIR_PROFILE =
  "Not everything said in this task is known to be from the person the profile is about, so you may not use it here.";
const NO_TURN = "This task has no turn running, so you may not change what is remembered here.";

/**
 * Where the bot's memory is; the profile only for a bot that uses it, in a turn whose words may.
 * A turn with a word said with only `operate`, or that read one in another chat, changes no more
 * than the task's own notes, and one that read anyone else's leaves the profile as it is. Where it
 * counts who wrote what (`wordsCount`), a call with no turn running changes nothing: there are no
 * words to go by.
 */
function placeFor(context: ToolContext, scope: MemoryScope): MemoryPlace {
  const { record, botsRoot, botId, turnId, profile, saving } = context;
  if (turnId === undefined && record.view(wordsCount)) refuse(NO_TURN);
  const read = record.view((state) => readIn(state, turnId));
  const manages = read !== "operate" && record.view((state) => wordsMayManage(state, turnId));
  if (context.elsewhere) {
    if (scope === "personal") refuse("On another computer, a bot keeps only its own memory.");
    if (scope === "bot" && !manages) refuse(NOT_THEIR_MEMORY);
    return { record, botsRoot, ...(saving && { saving }) };
  }
  if (scope === "personal" && !record.view((state) => state.bot(botId)?.usesProfile === true)) {
    refuse("You don't use the person's profile: the person turned it off for you.");
  }
  const theirs = read === undefined && record.view((state) => wordsMayUseProfile(state, turnId));
  if (scope === "personal" && !theirs) refuse(NOT_THEIR_PROFILE);
  if (scope !== "task" && !manages) refuse(NOT_THEIR_MEMORY);
  return { record, botsRoot, ...(theirs && { profile }), ...(saving && { saving }) };
}

const sourceOf = ({ botId, taskId, turnId }: ToolContext): MemorySource => ({
  by: "bot",
  botId,
  taskId,
  turnId: turnId ?? null,
});

export const rememberTool = defineTool({
  name: "remember",
  description:
    "Saves one thing to remember, in a scope: personal for what is true of the person, bot for " +
    "what you should know next time, task for what matters only in this task. Each is given to " +
    "you at the start of your turns, and personal to each of the person's bots that uses their " +
    "profile. Returns the text as saved, that it was already there, or why it was refused.",
  input: {
    scope: SCOPE,
    text: z
      .string()
      .max(MEMORY_ITEM_MAX_CHARS * 2)
      .describe(`What to remember: one plain line, at most ${MEMORY_ITEM_MAX_CHARS} characters.`),
  },
  run({ scope, text }, context) {
    const { botId, taskId } = context;
    const place = placeFor(context, scope);
    const saved = remember(place, botId, taskId, scope, text, sourceOf(context), Date.now());
    if (saved.existed) {
      return {
        text: `Already remembered in ${WHERE[scope]}: ${saved.text}`,
        title: saved.text,
        existed: true,
      };
    }
    return { text: `Remembered in ${WHERE[scope]}: ${saved.text}`, title: saved.text };
  },
});

export const forgetTool = defineTool({
  name: "forget",
  description:
    "Moves one remembered thing from a scope to its archive, named by its text as you were given " +
    "it. The person can put it back; nothing in the archive is given to you. Scope bot looks in " +
    "MEMORY.md, then USER.md. Returns the text archived, or why nothing was.",
  input: {
    scope: SCOPE,
    item: z
      .string()
      .max(MEMORY_ITEM_MAX_CHARS * 2)
      .describe("The item's text, or its id."),
  },
  run({ scope, item }, context) {
    const { botId, taskId } = context;
    const place = placeFor(context, scope);
    const gone = forget(place, botId, taskId, scope, item, sourceOf(context), Date.now());
    if (gone === undefined) return refuse(`Nothing like that is in ${WHERE[scope]}.`);
    return { text: `Forgot from ${WHERE[scope]}: ${gone}`, title: gone };
  },
});

export const replaceMemoryTool = defineTool({
  name: "replace_memory",
  description:
    "Replaces one remembered thing in place, in the scope it is in, when the person corrects it or " +
    "it changed: named by its text as you were given it, and its new text. Use this rather than " +
    "remember for a correction, so the old and the new never stand side by side. Scope bot looks " +
    "in MEMORY.md, then USER.md. It never moves the item to another scope. Returns what it was and " +
    "what it is now; when it was changed since you were given it, what it says now, and nothing is " +
    "replaced: tell the person before you try again.",
  input: {
    scope: SCOPE,
    item: z
      .string()
      .max(MEMORY_ITEM_MAX_CHARS * 2)
      .describe("The item's text as you were given it, or its id."),
    text: z
      .string()
      .max(MEMORY_ITEM_MAX_CHARS * 2)
      .describe(`Its new text: one plain line, at most ${MEMORY_ITEM_MAX_CHARS} characters.`),
  },
  run({ scope, item, text }, context) {
    const { botId, taskId } = context;
    const place = placeFor(context, scope);
    const done = replace(place, botId, taskId, scope, item, text, sourceOf(context), Date.now());
    if (done === undefined) {
      return refuse(
        `Nothing like that is in ${WHERE[scope]}, so nothing was replaced. Ask the person which item to change.`,
      );
    }
    const { id } = done;
    // Only a call that wrote nothing already says it.
    if (id === undefined) {
      return {
        text: `Already says that in ${WHERE[scope]}: ${done.text}`,
        title: done.text,
        existed: true,
      };
    }
    return {
      text:
        done.reads === undefined
          ? `Replaced in ${WHERE[scope]}: “${done.was}” is now “${done.text}”`
          : `Replaced in ${WHERE[scope]}: “${done.was}” now reads “${done.reads}”`,
      title: done.text,
      // Its receipt finds this change by the call's work item, never by its words.
      placed: (row: string) => placeChange(place, botId, id, row),
    };
  },
});

/**
 * The memory tools as a session on another computer has them: no personal scope, as the person's
 * profile stays on this one (#2531).
 */
export const MEMORY_TOOLS_ELSEWHERE: readonly Tool[] = [
  {
    ...rememberTool,
    description:
      "Saves one thing to remember, in a scope: bot for what you should know next time, task for " +
      "what matters only in this task. Each is given to you at the start of your turns. Returns " +
      "the text as saved, that it was already there, or why it was refused.",
    input: { ...rememberTool.input, scope: SCOPE_ELSEWHERE },
  },
  { ...forgetTool, input: { ...forgetTool.input, scope: SCOPE_ELSEWHERE } },
  { ...replaceMemoryTool, input: { ...replaceMemoryTool.input, scope: SCOPE_ELSEWHERE } },
];
