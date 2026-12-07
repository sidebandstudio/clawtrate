import { z } from "zod";
import { defineTool, refuse } from "./tool.ts";

export const renameBot = defineTool({
  name: "rename_bot",
  description:
    "Changes your own name, the one the person sees for you. The task shows a line saying you " +
    "renamed yourself, and the person can undo it. Returns your new name once it is saved, or " +
    "why it was refused.",
  input: { name: z.string().describe("Your new name: one line of text, at most 80 characters.") },
  async run({ name }, context) {
    const { botId, taskId } = context;
    const result = context.commit("bot.rename", { botId, name, by: "bot", taskId });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const id = result.receipt.commandId;
    const settled = await context.nextEvent(
      (event) =>
        event.kind === "bot.settled" &&
        (event.payload.rename as { id?: unknown } | undefined)?.id === id,
    );
    if (settled === undefined) return "Your name is being changed.";
    if (typeof settled.payload.failure === "string") return refuse("Your name could not be saved.");
    return `Your name is now ${(settled.payload.bot as { name: string }).name}.`;
  },
});
