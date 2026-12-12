// A bot as the engine keeps it on disk, read while the engine runs: its folder under the engine's
// home (`bots/<id>`), whose `bot.json` holds its settings and whose own files are its
// instructions. A bot deleted but kept is under `bots/.removed`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";

const ROOT = join(import.meta.dirname, "..");

/** The bots root of the run's engine: the shared one, or that of the record `run`. */
export const botsRoot = (run = process.env.CLAWTRATE_E2E_RUN!) =>
  join(devRunDir(ROOT, `e2e-${run}-engine`), "engine", "bots");

export type KeptBot = {
  id: string;
  name: string;
  label?: string;
  picture: unknown;
  agent: string;
  model: string | null;
  effort: string | null;
};

/** The bot's settings as its `bot.json` holds them; null once its folder is gone. */
export function keptBot(botId: string, run?: string): KeptBot | null {
  const path = join(botsRoot(run), botId, "bot.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as KeptBot;
}

/** The id of the ready bot named `name`, or null when no folder holds one. */
export function botNamed(name: string, run?: string): string | null {
  const root = botsRoot(run);
  for (const id of readdirSync(root)) {
    if (id.startsWith(".")) continue;
    if (keptBot(id, run)?.name === name) return id;
  }
  return null;
}

/** One of the bot's own files, as the engine wrote it; null when it has none. */
export function botFile(botId: string, name: string, run?: string): string | null {
  const path = join(botsRoot(run), botId, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** The folders of `botId` kept after a delete, under `.removed`. */
export function removedFolders(botId: string, run?: string): string[] {
  const removed = join(botsRoot(run), ".removed");
  if (!existsSync(removed)) return [];
  return readdirSync(removed).filter((entry) => entry.startsWith(`${botId}-`));
}
