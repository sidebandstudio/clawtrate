// Whether what is at a bot's path is still that bot's own folder, asked right before anything is
// saved there. A person can put another folder in its place by hand, such as that of a deleted bot
// whose name was used again. Its `bot.json` has the same id, but not when the bot was made. A backup
// of the same bot has both, and counts as its own folder.
import { homedir } from "node:os";
import { join } from "node:path";
import { fromHome } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { missingFolderWords } from "../wire/frames.ts";
import { folderIdentity } from "./index.ts";

/**
 * Why nothing may be saved in the folder at a bot's path, when that is gone or not the bot's own;
 * undefined when it may. One whose `bot.json` can't be read now, or is damaged, says neither: the
 * save itself decides.
 */
export function notOwnFolder(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
): string | undefined {
  const row = record.view((state) => state.bot(botId));
  if (row === undefined || (row.status !== "ready" && row.failure !== "missing")) return undefined;
  if (folderIdentity(botsRoot, row) !== "missing") return undefined;
  const { title, reason } = missingFolderWords(
    row.name,
    fromHome(join(botsRoot, botId), homedir()),
  );
  return `${title} ${reason}`;
}
