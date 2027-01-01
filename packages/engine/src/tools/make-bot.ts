import { MAIN_CHAT_MARKDOWN } from "../wire/frames.ts";
import { z } from "zod";
import { MAX_MADE_CHAIN, ONE_SUGGESTED } from "../bots/make.ts";
import { defineTool, refuse } from "./tool.ts";

const SUGGESTED =
  "The person sees a card with this name and job. They make the bot there, or change it first. " +
  "Nothing is made yet. Don't say it's ready. The iPhone app shows only the name, so say in a few " +
  "words what the bot is for.";

export const makeBot = defineTool({
  name: "make_bot",
  description:
    "Makes a new bot with the job you give it: it runs on your own agent, model, effort, speed " +
    "and permissions, on the subscription the person chose for new bots or else your own, and " +
    "has its own main conversation. Use it only when the person has asked you for a new bot " +
    "and has given or agreed what its job is. It works only in your main conversation, in " +
    "answer to the person's own message, once a turn. Asked anywhere else, don't call it: tell " +
    "the person you can make a bot only from your main chat. " +
    `End that reply with this exact Markdown link: ${MAIN_CHAT_MARKDOWN}\n` +
    "A bot made " +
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
    // Its card stands, as after a run that was tried again.
    if (error === ONE_SUGGESTED) return { text: ONE_SUGGESTED, existed: true };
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
    return { text: `Made ${madeName}, id ${id}.`, title: madeName };
  },
});
