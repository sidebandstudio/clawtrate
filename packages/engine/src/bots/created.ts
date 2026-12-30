// What became of a `bot.create` or a `bot.duplicate` whose answer never reached the app that sent
// it, found by the command's own id and nothing else: never by the bot's name, which another
// person's bot may have, and never saying whose it was. It only reads. The engine keeps a receipt
// for every command and never prunes one, so the answer outlives a restart.
import { prunedThrough } from "../log.ts";
import type { Reader } from "../types.ts";
import {
  botNotMadeLine,
  MAX_MESSAGE_COMMAND_ID_CHARS,
  type BotCreated,
  type BotPurged,
} from "../wire/frames.ts";

const NONE: BotCreated = { state: "none" };

export const BOT_CREATED_READERS: Record<string, Reader> = {
  "bot.created"(db, { commandId, withSequence }, state) {
    if (
      typeof commandId !== "string" ||
      commandId === "" ||
      commandId.length > MAX_MESSAGE_COMMAND_ID_CHARS
    ) {
      return { refused: "Bad read." };
    }
    const answer = (value: BotCreated) => ({ value });
    const receipt = db
      .prepare(
        `SELECT status, error, made_json, accepted_at, result_sequence FROM receipts
         WHERE command_id = ? AND kind IN ('bot.create', 'bot.duplicate')`,
      )
      .get(commandId);
    if (receipt === undefined) return answer(NONE);
    if (receipt.status === "refused") {
      return answer({ state: "refused", refused: String(receipt.error ?? "refused") });
    }
    const [botId] = JSON.parse(String(receipt.made_json)) as string[];
    if (botId === undefined) return { refused: "That bot can't be read." };
    // A bot deleted for good leaves its id free: one made since under it isn't this one.
    const bot = db
      .prepare(
        "SELECT status, failure FROM bots WHERE id = ? AND created_at = ? AND bot_sequence <= ?",
      )
      .get(botId, receipt.accepted_at!, receipt.result_sequence!);
    if (bot === undefined) {
      // A copy that failed leaves no row, only why, for as long as the events are kept.
      const gone = db
        .prepare(
          `SELECT payload_json FROM events
           WHERE sequence > ? AND kind = 'bot.purged' AND json_extract(payload_json, '$.botId') = ?
           ORDER BY sequence LIMIT 1`,
        )
        .get(receipt.result_sequence!, botId);
      // A bot that was never made can have given its place to the next of its name (`placeOf`).
      const next =
        gone === undefined && Number(receipt.result_sequence) >= prunedThrough(db)
          ? db.prepare("SELECT 1 FROM bots WHERE id = ?").get(botId)
          : undefined;
      if (next !== undefined) return answer({ state: "refused", refused: botNotMadeLine(null) });
      const { copy } = JSON.parse(String(gone?.payload_json ?? "{}")) as Partial<BotPurged>;
      return answer(copy === undefined ? { state: "removed" } : { state: "refused", copy });
    }
    if (bot.status === "creating") return answer({ state: "making" });
    if (bot.status === "removed") return answer({ state: "removed" });
    // Made, and its folder gone since, is `missing`; any other failure is of its making.
    if (bot.status === "failed" && bot.failure !== "missing") {
      return answer({
        state: "refused",
        refused: botNotMadeLine(bot.failure),
      });
    }
    const botSequence = withSequence === true ? state.bot(botId)?.botSequence : undefined;
    return answer({ state: "made", botId, ...(botSequence !== undefined && { botSequence }) });
  },
};
