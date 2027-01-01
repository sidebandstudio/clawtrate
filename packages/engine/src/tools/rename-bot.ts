import { z } from "zod";
import { BOT_NAME } from "../bots/record.ts";
import { settingKey } from "../setting-written.ts";
import { askForOther, OTHER_BOT, otherBot } from "./asked-bots.ts";
import { defineTool, refuse } from "./tool.ts";

export const renameBot = defineTool({
  name: "rename_bot",
  description:
    "Changes your own name, the one the person sees for you, or another bot's, as in \"rename Otto " +
    'to Hugo": give that one as bot. Use it when the person asks, at once. The task ' +
    "shows a line saying so, and the person can undo it. Returns the new name " +
    "once it is saved, or why it was refused.",
  input: {
    name: z.string().describe("The new name: one line of text, at most 80 characters."),
    bot: OTHER_BOT,
  },
  async run({ name, bot: named }, context) {
    const other = otherBot(context, named);
    if (other?.name === name.trim()) return `${other.name} has that name already.`;
    if (other !== undefined) {
      const key = settingKey(BOT_NAME, other.id);
      await askForOther(context, key, other, `Rename ${other.name} to ${name.trim()}?`);
    }
    const whose = other === undefined ? "Your" : `${other.name}'s`;
    const { taskId } = context;
    const botId = other?.id ?? context.botId;
    const result = context.commit("bot.rename", { botId, name, by: "bot", taskId });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const id = result.receipt.commandId;
    const settled = await context.nextEvent(
      (event) => event.kind === "bot.settled" && event.payload.requestId === id,
    );
    if (settled === undefined) return `${whose} name is being changed.`;
    if (typeof settled.payload.failure === "string")
      return refuse(`${whose} name could not be saved.`);
    return `${whose} name is now ${(settled.payload.bot as { name: string }).name}.`;
  },
});
