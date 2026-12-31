// A bot proposing a bot team (#4322): what it needs to read first, and the proposal itself. Neither
// tool makes, changes or removes a team: only a person's save does (`bots/teams.ts`).
import { z } from "zod";
import { isClosedTo } from "../bots/bot.ts";
import { readBotFile } from "../bots/index.ts";
import { whyNotReady, type BotRow } from "../bots/record.ts";
import { BOT_TEAM_GONE } from "../bots/teams.ts";
import type { StateView } from "../types.ts";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_MIN_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
} from "../wire/frames.ts";
import { botNamed } from "./message-bot.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import {
  askedIn,
  defineTool,
  madeBefore,
  nextAskId,
  refuse,
  receiptRefusal,
  type ToolContext,
} from "./tool.ts";

const TOOL = "propose-bot-team";
/** The first line of a bot's job is given up to this many characters. */
const JOB_CHARS = 160;
const SHOWN =
  "The card is in this chat. Nothing is saved until the person reviews and saves it there. End " +
  "your turn with at most one short sentence, without repeating the card.";
/** Said beside teams given by name alone. */
const TOO_LONG = "Too many to give whole. Call list_bot_teams with a team's id to read that one.";
/** Told a retry of a card its earlier attempt showed. */
const ALREADY = "You already showed this card in this chat.";
/** Told a retry once the person saved its earlier attempt's card. */
const SAVED = "The person has already saved the card in this chat. Don't propose it again.";

/** What the bot is for; nothing for one that takes no messages from the bot that asks. */
function jobOf(context: ToolContext, bot: BotRow): string {
  if (isClosedTo(bot.closedTo, context.botId)) return "";
  try {
    const { text } = readBotFile(context.botsRoot, bot.id, "SOUL.md");
    const line = text.split(/\r?\n/u).find((each) => each.trim() !== "") ?? "";
    return line.trim().slice(0, JOB_CHARS);
  } catch {
    return "";
  }
}

export const listBotTeams = defineTool({
  name: "list_bot_teams",
  description:
    "Lists the person's bots, you among them, and their bot teams: what you need before " +
    "propose_bot_team. For each bot its id, name and the first line of its job; not_ready says why " +
    "one can't join a team now, and refuses_messages_from names the bots that can't lead a team " +
    "it is on, or everyone. For each team its id, name, goal, example task, lead, revision, and " +
    "its bots with what each does there. When that is too long, each team comes with its id, name " +
    "and revision alone: call it again with that team's id. It changes nothing.",
  input: {
    team: z.string().optional().describe("A bot team's id, for that team alone."),
  },
  run({ team: only }, context) {
    const { bots, teams } = context.record.view((state) => ({
      bots: state.bots(),
      teams: state.botTeams(),
    }));
    const nameOf = (id: string | null) => bots.find((bot) => bot.id === id)?.name ?? null;
    const wanted = only === undefined ? teams : teams.filter((team) => team.id === only);
    if (only !== undefined && wanted.length === 0) refuse(BOT_TEAM_GONE);
    const said = {
      bots: bots
        .filter((bot) => bot.status !== "removed")
        .map((bot) => {
          const job = jobOf(context, bot);
          const refuses = bot.closedTo === "all" ? "everyone" : bot.closedTo;
          return {
            id: bot.id,
            name: bot.name,
            ...(bot.id === context.botId && { you: true }),
            ...(job !== "" && { job }),
            ...(bot.status !== "ready" && { not_ready: whyNotReady(bot) }),
            ...(refuses && { refuses_messages_from: refuses }),
          };
        }),
      teams: wanted.map((team) => ({
        id: team.id,
        name: team.name,
        goal: team.goal,
        example: team.example,
        lead: nameOf(team.leadBotId),
        revision: team.revision,
        bots: team.members.map(({ botId, role }) => ({
          id: botId,
          name: nameOf(botId),
          role,
          ...(bots.find((bot) => bot.id === botId)?.status === "removed" && { removed: true }),
        })),
      })),
    };
    const whole = JSON.stringify(said);
    if (whole.length <= MAX_TOOL_RESULT_CHARS) return whole;
    const named = wanted.map(({ id, name, revision }) => ({ id, name, revision }));
    return JSON.stringify({ ...said, teams: named, note: TOO_LONG });
  },
});

const BOT = z.string().min(1).max(256);

export const proposeBotTeam = defineTool({
  name: "propose_bot_team",
  description:
    "Shows the person a card in this chat proposing a bot team: several of their bots that work " +
    "together, one that leads, and what each does. Use it only when the person asks you, in this " +
    "chat, for a bot team or a change to one. Call list_bot_teams first, and name only bots it " +
    "lists. Nothing is saved: the person reviews the card, changes what they like, and saves it. " +
    "For a change give team and revision as list_bot_teams gave them; what you leave out stays as " +
    "it is, but give bots whole. A role is words: it gives a bot no permission, account or file. A " +
    "new proposal in this chat takes the place of the one before, so propose one bot team at a " +
    "time. The card shows in Clawtrate on a computer; the iPhone app can't show it yet.",
  input: {
    team: z
      .string()
      .optional()
      .describe("For a change: the bot team's id. Leave out for a new one."),
    revision: z.number().int().optional().describe("For a change: the revision you read."),
    name: z
      .string()
      .optional()
      .describe(`Its name: one line, at most ${BOT_TEAM_NAME_MAX_CHARS} characters.`),
    goal: z
      .string()
      .optional()
      .describe(`What it should deliver, at most ${BOT_TEAM_GOAL_MAX_CHARS} characters.`),
    example: z
      .string()
      .optional()
      .describe(
        `A task the person could try it with, at most ${BOT_TEAM_GOAL_MAX_CHARS} characters.`,
      ),
    lead: BOT.optional().describe(
      "The name or id of the bot that leads: one of bots. It answers the person and asks the others.",
    ),
    bots: z
      .array(
        z.object({
          bot: BOT.describe("The bot's name or id."),
          role: z
            .string()
            .min(1)
            .describe(
              `What it does there: one line, at most ${BOT_TEAM_ROLE_MAX_CHARS} characters.`,
            ),
        }),
      )
      .optional()
      .describe(`Every bot on it, the lead too: ${BOT_TEAM_MIN_BOTS} to ${BOT_TEAM_MAX_BOTS}.`),
  },
  run(input, context) {
    const { botId, taskId, turnId, record } = context;
    const all = record.view((state) => state.bots());
    const idOf = (named: string): string =>
      botNamed(all, named)?.id ??
      refuse(`No bot is named ${named}. Call list_bot_teams for the bots.`);
    const { team: teamId, revision, name, goal, example, lead, bots } = input;
    const proposed = {
      ...(teamId !== undefined && { teamId, revision }),
      ...(name !== undefined && { name }),
      ...(goal !== undefined && { goal }),
      ...(example !== undefined && { example }),
      ...(lead !== undefined && { leadBotId: idOf(lead) }),
      ...(bots && { members: bots.map(({ bot, role }) => ({ botId: idOf(bot), role })) }),
    };
    const saved = (state: StateView, messageId: string): boolean => {
      const line = state.message(messageId)?.line;
      return line?.kind === "bot-team-proposed" && line.receipt !== null;
    };
    // A turn that retries one stopped on a usage limit shows no second card for the same proposal,
    // while its first is the chat's newest, the only one to press, or was saved.
    const before = madeBefore(context, (state, earlier) => {
      const newest = state
        .messages(taskId)
        .findLast((message) => message.line?.kind === "bot-team-proposed")?.id;
      // The command made the proposal's id, then its message's.
      return askedIn(state, TOOL, earlier, proposed)
        .made.map((made) => ({ id: made[1]! }))
        .filter(({ id }) => id === newest || saved(state, id));
    });
    if (before !== undefined) {
      const done = record.view((state) => saved(state, before.id));
      return { text: done ? SAVED : ALREADY, existed: true };
    }
    const { receipt } = context.commit(
      "botTeam.propose",
      { botId, taskId, turnId, ...proposed },
      nextAskId(context, TOOL, proposed),
    );
    if (receipt.status === "refused") throw receiptRefusal(receipt);
    return SHOWN;
  },
});

export const showTeamPlan = defineTool({
  name: "show_team_plan",
  description:
    "Show the person a plan for the helpers in this team chat. Give one to five independent steps. They start together only when the person presses Start. Write the exact message for each helper. Files can't go with a plan yet.",
  input: {
    steps: z
      .array(
        z.strictObject({
          bot: BOT.describe("A helper's name or id."),
          brief: z.string().min(1),
          files: z.unknown().optional(),
        }),
      )
      .min(1)
      .max(5),
    files: z.unknown().optional(),
  },
  run({ steps, files }, context) {
    if (files !== undefined || steps.some((step) => step.files !== undefined))
      refuse("Files can't go with a plan yet.");
    const { record, botId, taskId, turnId } = context;
    const all = record.view((state) => state.bots());
    const proposed = steps.map(({ bot, brief }) => ({
      botId: botNamed(all, bot)?.id ?? refuse("Choose a helper in this chat by name or id."),
      brief,
    }));
    const tool = "show-team-plan";
    // Replaying a call after a usage limit must not replace the person's card.
    const before = madeBefore(context, (state, earlier) =>
      askedIn(state, tool, earlier, proposed).made.flatMap((ids) => {
        const id = ids.at(-1);
        if (!id) return [];
        const line = state.message(id)?.line;
        return line?.kind === "team-plan" ? [{ id, started: line.receipt !== null }] : [];
      }),
    );
    if (before)
      return {
        text: before.started
          ? "The person already started this plan."
          : "This plan is already in the chat. Tell the person to press Start in Clawtrate on a computer.",
        existed: true,
      };
    const { receipt } = context.commit(
      "botTeam.plan",
      { botId, taskId, turnId, steps: proposed },
      nextAskId(context, tool, proposed),
    );
    if (receipt.status === "refused") refuse(receipt.error ?? "Couldn't show the plan.");
    return "Tell the person to review the plan and press Start in Clawtrate on a computer. No helper has started yet. End your turn.";
  },
});
