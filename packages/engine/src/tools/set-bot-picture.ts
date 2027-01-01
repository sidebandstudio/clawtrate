import { z } from "zod";
import { PICTURE_MAX_BYTES } from "../bots/index.ts";
import { BOT_PICTURE } from "../bots/record.ts";
import { settingKey } from "../setting-written.ts";
import { askForOther, OTHER_BOT, otherBot } from "./asked-bots.ts";
import { keysReviewed } from "./key-review.ts";
import { botFile, defineTool, refuse } from "./tool.ts";

/** When a bot may take a picture file as its own, as its tool and its rules both say it (#435). */
export const PICTURE_FILE_RULE =
  "Use a picture file as your own picture only when the person gave you that picture or asked " +
  "for it: never make one for yourself or offer one. A drawn creature is yours to choose.";

export const setBotPicture = defineTool({
  name: "set_bot_picture",
  description:
    "Changes your own picture, the one the person sees for you, or another bot's when the person " +
    "asks for that and you give it as bot: either a drawn creature in a " +
    "colour, or a PNG, JPEG or WebP file in your own folder (at most 2 MB). Give creature and " +
    `colour, or file, not both. ${PICTURE_FILE_RULE} ` +
    "The task shows a line saying you changed it, and the person can undo it. Returns once the " +
    "picture is saved, or why it was refused.",
  input: {
    creature: z.string().max(100).optional().describe("A creature to draw, in a word or two."),
    colour: z.string().max(100).optional().describe("Its colour, in a word or two."),
    file: z
      .string()
      .max(1024)
      .optional()
      .describe("A picture file's path inside your folder, such as images/me.png."),
    bot: OTHER_BOT,
  },
  async run({ creature, colour, file, bot: named }, context) {
    const drawn = creature !== undefined || colour !== undefined;
    if (drawn === (file !== undefined)) {
      return refuse("Give a creature and a colour, or a file, not both.");
    }
    const bytes = file === undefined ? undefined : botFile(context, file, PICTURE_MAX_BYTES);
    if (file && bytes)
      await keysReviewed(context, [{ parts: file.split(/[\\/]/), bytes: () => bytes }]);
    const other = otherBot(context, named);
    if (other !== undefined) {
      const key = settingKey(BOT_PICTURE, other.id);
      await askForOther(context, key, other, `Change ${other.name}'s picture?`);
    }
    const whose = other === undefined ? "Your" : `${other.name}'s`;
    const picture = bytes ? { bytes: Buffer.from(bytes).toString("base64") } : { creature, colour };
    const { taskId } = context;
    const botId = other?.id ?? context.botId;
    const result = context.commit("bot.picture", { botId, picture, by: "bot", taskId });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const id = result.receipt.commandId;
    const settled = await context.nextEvent(
      (event) => event.kind === "bot.settled" && event.payload.requestId === id,
    );
    if (settled === undefined) return `${whose} picture is being changed.`;
    if (typeof settled.payload.failure === "string")
      return refuse(`${whose} picture could not be saved.`);
    return `${whose} picture is changed. The task shows a line saying so, and the person can undo it.`;
  },
});
