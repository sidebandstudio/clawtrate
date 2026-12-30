// The tools a bot does what Settings does to the person's bots with, when they ask it to in the chat
// (#3873; `bots/asked.ts`). The bot is named as the person named it: a name several bots have is
// asked about, never guessed.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { APPS_OFF } from "../apps/on.ts";
import {
  appsStayLine,
  botGoesLine,
  FOLDER_LINE,
  leadLine,
  onlyCopyLine,
  saidElsewhereLine,
  TASKS_STAY,
} from "../bots/delete-words.ts";
import { nameInLine } from "../bots/make.ts";
import { BOT_DELETED, neverMade, sameName, type BotRow } from "../bots/record.ts";
import type { SettingWords } from "../setting-changes.ts";
import { settingKey } from "../setting-written.ts";
import type { Payload } from "../types.ts";
import type { BotTeamLeft } from "../wire/frames.ts";
import { commandScope } from "../wire/scopes.ts";
import { CHANGED } from "./asking.ts";
import { ask, heldToRun, runAsks } from "./change-setting.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

const NOT_COPIED = "The copy could not be made. Nothing was changed.";
const NOT_DELETED = "That bot could not be deleted. It is still there.";
/** What the bot says of the folder once the bot is deleted: its settings are gone until Undo. */
const FOLDER_AFTER =
  "To delete its folder too, the person undoes this first and then deletes it in its settings.";

/** The one bot called `named`, removed ones left out; or a refusal. */
function theBot(context: ToolContext, named: string) {
  const name = named.trim();
  const called = context.record.view((state) =>
    state.bots().filter((bot) => bot.status !== "removed" && sameName(bot.name, name)),
  );
  // One that was never made is meant only when no other has the name.
  const there = called.filter((bot) => !neverMade(bot));
  const [first, second] = there.length > 0 ? there : called;
  if (first === undefined) return refuse("No bot has that name. Nothing was changed.");
  if (second === undefined) return first;
  return refuse(
    `More than one of the person's bots is called ${first.name}, so nothing was changed. Ask them ` +
      "which one they mean: they can rename one first, or do it in that bot's settings.",
  );
}

/** Refuses the call when its command would be refused now. */
function heldTo(context: ToolContext, kind: string, payload: Payload): void {
  const refused = context.refusal(kind, payload);
  if (refused !== undefined) refuse(refused);
}

export const copyBot = defineTool({
  name: "copy_bot",
  description:
    "Makes a copy of one of the person's bots, you included, as Duplicate in its settings does: " +
    "the same job, instructions, picture, Knowledge and settings under another name, with none of its " +
    "chats, memory, routines or access to accounts. Use it when the person asks, with the bot named " +
    "as they named it. The task shows a line saying so, and the person can undo it until someone " +
    "uses the copy. In a run the person's own message didn't start it asks them first. Returns " +
    "what was made, or why nothing was.",
  input: {
    bot: z.string().describe("The name of the bot to copy; your own name to copy yourself."),
    name: z
      .string()
      .optional()
      .describe(
        "The copy's name, when the person gave one: one line, at most 80 characters, not another " +
          "bot's. Leave it out for the bot's name with \"copy\" after it.",
      ),
  },
  ownCard: true,
  async run({ bot, name: given }, context) {
    heldToRun(context);
    const source = theBot(context, bot);
    const name = (given ?? "").trim() || `${source.name} copy`;
    const { botId, taskId, turnId } = context;
    const payload = { botId, taskId, turnId, sourceId: source.id, name };
    heldTo(context, "bot.copy", payload);
    if (runAsks(context, commandScope("bot.duplicate"))) {
      const card = `Make a copy of ${nameInLine(source.name)}, called ${name}?`;
      await ask(context, `bot-copied:${source.id}`, { card });
      // Allow does what the card showed: under another name since, it is another copy.
      const now = context.record.view((state) => state.bot(source.id));
      if (now?.name !== source.name) refuse(CHANGED);
    }
    const result = context.commit("bot.copy", payload);
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? NOT_COPIED);
    const id = result.receipt.made[0];
    const settled = await context.nextEvent(
      (event) =>
        event.payload.botId === id &&
        (event.kind === "bot.purged" ||
          (event.kind === "bot.settled" && typeof event.payload.status === "string")),
    );
    if (settled === undefined) return "The copy is being made. The task will say once it is.";
    // A copy that fails leaves no bot.
    if (settled.kind === "bot.purged" || settled.payload.status !== "ready")
      return refuse(NOT_COPIED);
    const made = (settled.payload.bot as { name: string }).name;
    return {
      text:
        `Made a copy of ${source.name}, called ${made}. The task shows a line saying so, and the ` +
        `person can undo it until someone uses ${made}.`,
      title: made,
    };
  },
});

/**
 * What the card says: what the delete dialog says of a delete that keeps the folder, the main of it
 * in the question itself and all of it in what the card opens to. Everyone who sees the chat reads
 * it, so of the bot's access and links it says "any", and never which it has.
 */
export function deleteCard(
  { record }: Pick<ToolContext, "record">,
  { id, name, arriving }: BotRow,
): Pick<SettingWords, "card" | "whole"> {
  const bot = nameInLine(name);
  const read = record.readers()["bot.teams"]!({ botId: id }) as { value: { teams: BotTeamLeft[] } };
  const leads = read.value.teams.filter((team) => team.leads);
  const list = (title: string, lines: string[]) =>
    [title, ...lines.map((line) => `- ${line}`)].join("\n");
  const apps = APPS_OFF === undefined ? record.view((state) => state.appsFor(id)) : [];
  const saved = apps.filter((app) => app.saved && app.botId === id).length;
  const goes = [
    botGoesLine(bot),
    "Any access to your accounts and any Slack or Discord link; Undo doesn't bring these back",
  ];
  const appsStay = saved > 0 ? appsStayLine(saved) : "";
  const stays = [TASKS_STAY, FOLDER_LINE, saidElsewhereLine(bot)];
  if (appsStay) stays.push(appsStay);
  return {
    card:
      `Delete ${bot}? ${arriving ? `${onlyCopyLine(bot)} ` : ""}` +
      "It leaves your sidebar with its tasks and routines. Its folder stays on this computer, and you can undo this from this chat on your computer." +
      (appsStay ? ` ${appsStay}` : ""),
    whole: [
      ...leads.map((team) => leadLine(bot, { team: team.name, chats: team.chats })),
      list("What goes", goes),
      list("What stays", stays),
      `To delete the folder too, use Delete in ${bot}'s settings instead.`,
    ].join("\n\n"),
  };
}

export const deleteBot = defineTool({
  name: "delete_bot",
  description:
    "Deletes one of the person's bots, never you, as Delete in its settings does, and keeps its " +
    "folder. Use it only when the person asks, with the bot named as they named it. It always asks " +
    "them first with a card, and waits for their answer, so don't ask them yourself. It never " +
    "deletes the bot's folder: if they want that too, don't call this, and tell them to use Delete " +
    "in that bot's settings instead. A bot that is working isn't deleted until that is done or " +
    "stopped. The task shows a line saying so, and the person can undo this from this chat on their " +
    `computer. ${FOLDER_AFTER} Returns what was deleted, or why nothing was.`,
  input: {
    bot: z.string().describe("The name of the bot to delete, as the person gave it."),
  },
  ownCard: true,
  async run({ bot }, context) {
    heldToRun(context);
    const target = theBot(context, bot);
    const { botId, taskId, turnId } = context;
    const payload = { botId, taskId, turnId, targetId: target.id };
    heldTo(context, "bot.delete", payload);
    const words = deleteCard(context, target);
    const seen = await ask(context, settingKey(BOT_DELETED, target.id), words);
    // Allow does what the card showed: another name, team or count of apps since isn't covered, nor
    // is a new bot that has the name and id of one deleted for good.
    const now = context.record.view((state) => state.bot(target.id));
    if (now?.createdAt !== target.createdAt || !isDeepStrictEqual(deleteCard(context, now), words))
      refuse(CHANGED);
    // Nor what was said to the bot since: the delete is refused in its own write.
    const { receipt } = context.commit("bot.delete", { ...payload, seen });
    if (receipt.refusedKind === "new-messages") return refuse(CHANGED);
    if (receipt.status === "refused") return refuse(receipt.error ?? NOT_DELETED);
    const settled = await context.nextEvent(
      (event) => event.kind === "bot.settled" && event.payload.requestId === receipt.commandId,
    );
    if (settled === undefined)
      return `${target.name} is being deleted. The task will say once it is.`;
    if (settled.payload.status !== "removed") return refuse(NOT_DELETED);
    return {
      text:
        `Deleted ${target.name}. Its folder stays on this computer. The task shows a line saying ` +
        `so, and the person can undo this from this chat on their computer. ${FOLDER_AFTER}`,
      title: target.name,
    };
  },
});

export const ASKED_BOT_TOOLS = [copyBot, deleteBot];
