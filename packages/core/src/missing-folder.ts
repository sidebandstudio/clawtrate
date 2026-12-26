import type { Bot } from "./types.ts";

export type FolderWords = { title: string; reason: string };

/** A missing folder's words, the same as the engine's refusals (`missingFolderWords` in its frames). */
export function folderWords(
  bot: Pick<Bot, "name" | "missingFolder"> | undefined,
): FolderWords | undefined {
  if (bot?.missingFolder === undefined) return undefined;
  return {
    title: `${bot.name}'s folder is missing.`,
    reason: `Put it back at ${bot.missingFolder}, or remove ${bot.name}.`,
  };
}
