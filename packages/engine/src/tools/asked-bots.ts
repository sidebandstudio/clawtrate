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
  notBackLine,
  onlyCopyLine,
  saidElsewhereLine,
  staysOffLine,
  TASKS_STAY,
} from "../bots/delete-words.ts";
import { backNotAsked } from "../bots/asked.ts";
import { numberedName } from "../bots/bot.ts";
import { canPutBack } from "../bots/deleted.ts";
import { nameInLine } from "../bots/make.ts";
import { BOT_DELETED, namedOther, neverMade, sameName, type BotRow } from "../bots/record.ts";
import { runOf, type SettingWords } from "../setting-changes.ts";
import { settingRefusal } from "../setting-refusal.ts";
import { settingKey } from "../setting-written.ts";
import type { Payload } from "../types.ts";
import { isOffered, type BotTeamLeft } from "../wire/frames.ts";
import { commandScope } from "../wire/scopes.ts";
import { CHANGED } from "./asking.ts";
import { ask, heldToRun, runAsks } from "./change-setting.ts";
import { defineTool, refuse, receiptRefusal, type ToolContext } from "./tool.ts";

const NOT_COPIED = "The copy could not be made. Nothing was changed.";
const NOT_DELETED = "That bot could not be deleted. It is still there.";
const NOT_BACK = "That bot could not be put back. It is still deleted. Try again in a moment.";
/** What the bot says of the folder once the bot is deleted: its settings are gone until Undo. */
const FOLDER_AFTER = "Only the person can delete its folder, after Undo.";

const NOT_ASKED =
  "You can change another bot only when the person asks you to in the chat. Nothing was changed.";

/** The input of a tool that changes the bot itself, and another where the person names one. */
export const OTHER_BOT = z
  .string()
  .optional()
  .describe("Another bot's name, when the person wants that one changed. Leave it out for you.");

/**
 * The other bot a call changes (#9114); undefined where it is the bot itself. Only a message of the
 * person's own, whose words may all change settings, may change another.
 */
export function otherBot(context: ToolContext, named: string | undefined): BotRow | undefined {
  if (named === undefined) return undefined;
  heldToRun(context);
  const found = theBot(context, named);
  if (found.id === context.botId) return undefined;
  if (runAsks(context, "manage", false)) return refuse(NOT_ASKED);
  if (found.status !== "ready" || !isOffered(found.agent))
    return refuse(`${found.name}'s settings can't be changed now. Nothing was changed.`);
  return found;
}

/** Asks before another bot is changed, where the bot that is asked asks before changes. */
export async function askForOther(
  context: ToolContext,
  key: string,
  other: BotRow,
  card: string,
): Promise<void> {
  if (!runAsks(context, "manage")) return;
  await ask(context, key, { card }, {});
  sameBot(context, other);
}

/** Refuses after a card whose bot was renamed, deleted or made anew meanwhile. */
export function sameBot(context: ToolContext, { id, name, createdAt }: BotRow): void {
  const now = context.record.view((state) => state.bot(id));
  if (now?.status !== "ready" || now.name !== name || now.createdAt !== createdAt) refuse(CHANGED);
}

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
      "which one they mean.",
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
          "bot's. Leave it out for the bot's name with \"copy\" after it, and a number where that " +
          "is taken.",
      ),
  },
  ownCard: true,
  async run({ bot, name: given }, context) {
    heldToRun(context);
    const source = theBot(context, bot);
    const plain = `${source.name} copy`;
    const taken = (each: string) =>
      context.record.view((state) => namedOther(state, each) !== undefined);
    const name = (given ?? "").trim() || (taken(plain) ? numberedName(plain, taken) : plain);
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
  /** It is the bot that asks: this chat goes with it. */
  itself = false,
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
      (itself
        ? "It leaves your sidebar with this chat, its other tasks and its routines."
        : "It leaves your sidebar with its tasks and routines.") +
      " You can put it back in Settings on your computer." +
      (appsStay ? ` ${appsStay}` : ""),
    whole: [
      ...leads.map((team) => leadLine(bot, { team: team.name, chats: team.chats })),
      list("What goes", goes),
      list("What stays", stays),
    ].join("\n\n"),
  };
}

export const deleteBot = defineTool({
  name: "delete_bot",
  description:
    "Deletes one of the person's bots, you included. Its folder stays on the computer. Call it at " +
    'once when the person asks, for "delete yourself" too, with the bot named as they named it. It ' +
    "always asks them first with a card that says what goes, and waits for their answer, so don't " +
    "ask or warn them yourself. Deleting yourself ends this run. The person can put a deleted bot " +
    "back in Settings on their computer. " +
    "A bot that is working isn't deleted until that is done or stopped. The task shows a line " +
    "the person can undo from this chat on their computer. Returns what was deleted, or why nothing was.",
  input: {
    bot: z
      .string()
      .describe(
        "The name of the bot to delete, as the person gave it; your own name for yourself.",
      ),
  },
  ownCard: true,
  async run({ bot }, context) {
    heldToRun(context);
    const target = theBot(context, bot);
    const { botId, taskId, turnId } = context;
    const payload = { botId, taskId, turnId, targetId: target.id };
    heldTo(context, "bot.delete", payload);
    const itself = target.id === botId;
    const words = deleteCard(context, target, itself);
    const seen = await ask(context, settingKey(BOT_DELETED, target.id), words);
    // Allow does what the card showed: another name, team or count of apps since isn't covered, nor
    // is a new bot that has the name and id of one deleted for good.
    const now = context.record.view((state) => state.bot(target.id));
    if (
      now?.createdAt !== target.createdAt ||
      !isDeepStrictEqual(deleteCard(context, now, itself), words)
    )
      refuse(CHANGED);
    // Nor what was said to the bot since: the delete is refused in its own write.
    const { receipt } = context.commit("bot.delete", { ...payload, seen });
    if (receipt.refusedKind === "new-messages") return refuse(CHANGED);
    if (receipt.status === "refused") throw receiptRefusal(receipt, NOT_DELETED);
    // Its own run stops with it, so nobody waits for what came of it here.
    if (itself) return "You are being deleted, and this run ends now. Say nothing more.";
    const settled = await context.nextEvent(
      (event) => event.kind === "bot.settled" && event.payload.requestId === receipt.commandId,
    );
    if (settled === undefined)
      return `${target.name} is being deleted. The task will say once it is.`;
    if (settled.payload.status !== "removed") return refuse(NOT_DELETED);
    return {
      text:
        `Deleted ${target.name}. Its folder stays on this computer. The task shows a line saying ` +
        `so with Undo, and the person can put it back in Settings on their computer later. ${FOLDER_AFTER}`,
      title: target.name,
    };
  },
});

export const putBackBot = defineTool({
  name: "put_back_bot",
  description:
    'Puts back a bot the person deleted, for "bring Otto back" or "I want Otto again": with its ' +
    "chats, memory and files, and its routines paused. Call it at once when the person asks for it " +
    "in the chat, with the bot named as they named it; it needs no card, so don't ask them first. " +
    "A bot deleted for good can't come back. The task shows a line saying so. Returns what the " +
    "person has to turn on again, or why nothing was changed.",
  input: {
    bot: z.string().describe("The name of the deleted bot, as the person gave it."),
  },
  ownCard: true,
  async run({ bot }, context) {
    heldToRun(context);
    const { botId, taskId, turnId, record, botsRoot } = context;
    // Which bots were deleted is told to nobody else.
    const run = record.view((state) => {
      const found = runOf(state, { botId, taskId, turnId });
      return "refused" in found ? found : backNotAsked(state, found.turn);
    });
    if (run !== undefined) return refuse(run.refused);
    const gone = record.view((state) => canPutBack(state, botsRoot));
    const [target, second] = gone.filter(({ name }) => sameName(name, bot.trim()));
    if (target === undefined) {
      // Asked for twice at once, or pressed in Settings just now.
      const coming = record.view((state) =>
        state
          .bots()
          .find(
            ({ id, name }) => sameName(name, bot.trim()) && state.botWorkWaiting(id, "bot.restore"),
          ),
      );
      if (coming) return `${coming.name} is being put back already. Tell the person so.`;
      const names = [...new Set(gone.map(({ name }) => nameInLine(name)))].slice(0, 20);
      return refuse(
        "No deleted bot with that name can be put back. Nothing was changed. " +
          (names.length === 0 ? "None can." : `These can: ${names.join(", ")}.`),
      );
    }
    if (second !== undefined)
      return refuse(
        settingRefusal(
          `More than one deleted bot was called ${target.name}, so nothing was changed. The person ` +
            "can choose which one to put back in Settings on their computer.",
          { place: "deleted-bots" },
        ),
      );
    const payload = { botId, taskId, turnId, targetId: target.botId };
    const { receipt } = context.commit("bot.put-back", payload);
    if (receipt.status === "refused") throw receiptRefusal(receipt, NOT_BACK);
    const settled = await context.nextEvent(
      (event) => event.kind === "bot.settled" && event.payload.botId === target.botId,
    );
    if (settled === undefined)
      return `${target.name} is being put back. The task will say once it is.`;
    if (settled.payload.status !== "ready")
      return refuse(
        `${target.name} is still deleted. ${notBackLine(settled.payload.failure, target.botId)}`,
      );
    // Everyone who sees the chat reads it, as they do the card of a delete.
    const off = staysOffLine(
      target,
      record.view((state) => state.team()),
    );
    return {
      text:
        `${target.name} is back, with its chats, memory and files. Tell the person so in one short ` +
        `sentence${off === "" ? "." : `, and this: ${off}`}`,
      title: target.name,
    };
  },
});

export const ASKED_BOT_TOOLS = [copyBot, deleteBot, putBackBot];
