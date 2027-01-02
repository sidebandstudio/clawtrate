import { z } from "zod";
import { suggestedIn } from "../bots/bot-proposal.ts";
import { MAX_MADE_CHAIN, nameInLine, ONE_SUGGESTED } from "../bots/make.ts";
import { defineTool, refuse } from "./tool.ts";

const SUGGESTED =
  "The person sees a card with this name and job. They make the bot there, or change it first. " +
  "Nothing is made yet. Don't say it's ready. The iPhone app shows only the name, so say in a few " +
  "words what the bot is for.";
/** `ONE_SUGGESTED`, once the person made the bot from its card, as `name`. */
const suggestedMade = (name: string): string =>
  "You have already suggested a bot in this turn; one turn suggests at most one. The person has " +
  `already made it, as ${nameInLine(name)}.`;

export const makeBot = defineTool({
  name: "make_bot",
  description:
    "Makes a new bot with the job you give it: it runs on your own agent, model, effort, speed " +
    "and permissions, on the subscription the person chose for new bots or else your own, and " +
    "has its own main conversation. Use it when the person asks for a new, second or another bot, " +
    'as in "make me a bot for recipes", and has given or agreed what its job is. It works in any ' +
    "chat with you, in answer to the person's own message, once a turn. A bot made " +
    `by bots goes at most ${MAX_MADE_CHAIN} deep. The task shows a line saying you made it, and ` +
    "the person can undo it until someone uses the new bot. Returns the new bot's name and id " +
    "once it is made, or why it was refused.",
  input: {
    name: z.string().describe("The new bot's name: one line of text, at most 80 characters."),
    job: z
      .string()
      .describe("What the new bot is for, as the person gave or agreed it; at most 64 KiB."),
  },
  refusal({ name, job }, { botId, taskId, refusal }) {
    return refusal("bot.make", { botId, taskId, name, job });
  },
  // Only suggested there (`bots/bot-proposal.ts`): its card is the person's to press, with no other.
  doneBefore: (_input, { record, taskId }) =>
    record.view((state) => state.googleReadIn(taskId).length > 0),
  async run({ name, job }, context) {
    const { botId, taskId } = context;
    const asks = context.stillAsks?.(context.turnId) === true;
    const result = context.commit("bot.make", {
      botId,
      taskId,
      name,
      job,
      ...(asks && { asks }),
    });
    const { status, error } = result.receipt;
    // Its card stands, as after a run that was tried again, until the person makes the bot from it.
    if (error === ONE_SUGGESTED) {
      const receipt = context.record.view((state) => {
        const turn = state.runningTurn(taskId);
        return turn && suggestedIn(state, turn)?.receipt;
      });
      const text = receipt && !receipt.failed ? suggestedMade(receipt.name) : ONE_SUGGESTED;
      return { text, existed: true };
    }
    if (status === "refused") return refuse(error ?? "Refused.");
    const made = result.events.find((event) => event.kind === "bot.made")?.payload;
    if (made === undefined) return { text: SUGGESTED, existed: true };
    const id = String(made.botId);
    const settled = await context.nextEvent(
      (event) =>
        event.kind === "bot.settled" &&
        event.payload.botId === id &&
        typeof event.payload.status === "string",
    );
    // The bot's name as the record made it.
    const recorded = context.record.shell().bots.find((bot) => bot.id === id)?.name;
    const titled = (text: string) => (recorded === undefined ? text : { text, title: recorded });
    if (settled === undefined) return titled(`The bot ${id} is being made.`);
    if (settled.payload.status !== "ready") return refuse(`The bot ${id} could not be made.`);
    const madeName = (settled.payload.bot as { name: string }).name;
    return {
      text:
        `Made ${madeName}, id ${id}. Tell the person its name and what it is for, in one or two ` +
        "short sentences.",
      title: madeName,
    };
  },
});
