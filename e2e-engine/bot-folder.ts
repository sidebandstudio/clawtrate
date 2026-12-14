// A bot as the engine keeps it on disk, read while the engine runs: its folder under the engine's
// home (`bots/<id>`), whose `bot.json` holds its settings and names its picture file, and whose own
// files are its instructions. A bot deleted but kept is under `bots/.removed`. The engine's own
// record, which it holds alone while it runs, is read only once its host has stopped.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";

const ROOT = join(import.meta.dirname, "..");

/** The home of the run's engine: the shared one, or that of the record `run`. */
const engineHome = (run = process.env.CLAWTRATE_E2E_RUN!) =>
  join(devRunDir(ROOT, `e2e-${run}-engine`), "engine");

/** The bots root of the run's engine: the shared one, or that of the record `run`. */
export const botsRoot = (run?: string) => join(engineHome(run), "bots");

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

/** The bytes of the bot's picture file, as `bot.json` names it; null when it has none. */
export function pictureBytes(botId: string, run?: string): Buffer | null {
  const picture = keptBot(botId, run)?.picture;
  if (typeof picture !== "string") return null;
  return readFileSync(join(botsRoot(run), botId, picture));
}

/** The engine's own id, from its record's meta table: read after its host has stopped. */
export function engineIdInRecord(run: string): string {
  const db = new DatabaseSync(join(engineHome(run), "record.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'engine_id'").get();
    return String(row!.value);
  } finally {
    db.close();
  }
}
