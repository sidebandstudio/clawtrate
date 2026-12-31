// The look at a bot's own folder that a run, a use of a connected account, and an answer to Slack or
// Discord each take for themselves, kept in the record for everything that goes by it.
import { randomUUID } from "node:crypto";
import type { EngineRecord } from "../record.ts";
import { type Bot, folderIdentity } from "./index.ts";

/**
 * Looks at the folder of a ready bot, and records what doesn't stand as the record has it: a folder
 * gone or not known to be its own, and that its settings file can't be opened, or can be again.
 */
export function lookAtFolder(
  record: EngineRecord,
  botsRoot: string,
  bot: Pick<Bot, "id" | "createdAt">,
): ReturnType<typeof folderIdentity> {
  const identity = folderIdentity(botsRoot, bot);
  if (identity !== "own" || record.view((state) => state.folderHeld(bot.id)) !== undefined)
    folderChanged(record, bot.id, identity);
  return identity;
}

/** `full`: after a full look at the folder. Only that brings back a bot that was missing it. */
export function folderChanged(
  record: EngineRecord,
  botId: string,
  identity: ReturnType<typeof folderIdentity>,
  full = false,
): void {
  record.commit({
    id: `bot-folder:${randomUUID()}`,
    kind: "bot.folder",
    payload: {
      botId,
      missing: identity === "missing",
      unverified: identity === "unverified",
      held: identity === "held",
      full,
    },
    at: Date.now(),
  });
}

/** `lookAtFolder`, by the bot's id: whether its settings file can't be opened now. */
export function folderHeldNow(record: EngineRecord, botsRoot: string, botId: string): boolean {
  const row = record.view((state) => state.bot(botId));
  return row?.status === "ready" && lookAtFolder(record, botsRoot, row) === "held";
}
