import { z } from "zod";
import { forget, MEMORY_ITEM_MAX_CHARS, remember, type MemoryPlace } from "../memory/index.ts";
import type { MemoryScope, MemorySource } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

const SCOPE = z
  .enum(["personal", "bot", "task"])
  .describe(
    "personal: the person's profile, for what is true of the person, which each of their bots " +
      "that uses it is given; bot: your own memory, MEMORY.md; task: notes for this task alone.",
  );

const WHERE: Record<MemoryScope, string> = {
  personal: "the person's profile",
  bot: "your memory",
  task: "this task's notes",
};

/** Where the bot's memory is; the profile only for a bot that uses it. */
function placeFor(context: ToolContext, scope: MemoryScope): MemoryPlace {
  const { record, botsRoot, botId, profile } = context;
  if (scope === "personal" && !record.view((state) => state.bot(botId)?.usesProfile === true)) {
    refuse("You don't use the person's profile: the person turned it off for you.");
  }
  return { record, botsRoot, profile };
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
