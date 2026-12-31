// Whether what is at a bot's path is still that bot's own folder, asked right before anything is
// saved there. A person can put another folder in its place by hand, such as that of a deleted bot
// whose name was used again. Its `bot.json` has the same id, but not when the bot was made. A backup
// of the same bot has both, and counts as its own folder.
import { homedir } from "node:os";
import { join } from "node:path";
import { fromHome } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { missingFolderWords } from "../wire/frames.ts";
import { SETTINGS_UNVERIFIED } from "./files.ts";
import { folderForSave, type OwnFolder } from "./index.ts";

export interface CheckedFolder {
  /** Why nothing may be saved there; undefined when it may. */
  refused?: string;
  /** Refused as the folder is gone or not the bot's own, not only out of reach for now. */
  missing?: true;
  /** The folder that was checked, for a write that is held to it. */
  own?: OwnFolder;
}

/**
 * Looks at the folder at a bot's path before a save. One that can't be looked at now, or whose
 * `bot.json` can't be opened, takes nothing until it can. One whose `bot.json` is gone or damaged
 * says neither: the save itself decides.
 */
export function checkFolder(record: EngineRecord, botsRoot: string, botId: string): CheckedFolder {
  const row = record.view((state) => state.bot(botId));
  if (row === undefined || (row.status !== "ready" && row.failure !== "missing")) return {};
  const found = folderForSave(botsRoot, row);
  if (found === "held") return { refused: SETTINGS_UNVERIFIED };
  if (found !== "missing") return { own: found };
  const { title, reason } = missingFolderWords(
    row.name,
    fromHome(join(botsRoot, botId), homedir()),
  );
  return { refused: `${title} ${reason}`, missing: true };
}

/** Why nothing may be saved in the folder at a bot's path (`checkFolder`); undefined when it may. */
export const notOwnFolder = (
  record: EngineRecord,
  botsRoot: string,
  botId: string,
): string | undefined => checkFolder(record, botsRoot, botId).refused;
