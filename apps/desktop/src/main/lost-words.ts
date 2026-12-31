// Where the words are that a quit would lose, as the page's storage didn't take them (#6988) or a
// sheet that nothing keeps on the disk holds them.
// The page says the keys it holds them under (`followUnsent` in packages/ui), never the words.
import {
  mainTaskKey,
  noticeName,
  RECORDING_DRAFT,
  waitingRecording,
  type BotHome,
  type ClawtrateState,
} from "@clawtrate/core";

/** Each draft's place, or the sentence for the one waiting recording. */
export type LostWords = ReadonlyMap<string, string>;

type Listed = Pick<ClawtrateState, "connection" | "bots" | "tasksByBot" | "botHomes">;

/** A page of a bot's Settings (`page-drafts.ts`, `Instructions.tsx`), by the bot. */
const SETTINGS =
  /^(?:knowledge|memory|about-you|skill|shared-skill|skill-edit|instructions):([^/]+)/;
type Home = Pick<BotHome, "gatewayId" | "engineId" | "bots" | "tasksByBot">;
const homeOf = (engineId: string, homes: readonly Home[]) =>
  homes.find((each) => (each.gatewayId ?? each.engineId) === engineId);
const UNLISTED = "a chat that isn't listed";

/** The engine and what follows it in a key: a chat's, or a list for a reply in a thread. */
function partsOf(key: string): { engineId: string; rest: string } | null {
  if (key.startsWith("[")) {
    try {
      const [scope, , task] = JSON.parse(key) as unknown[];
      return partsOf(`${String(scope)}|${String(task)}`);
    } catch {
      return null;
    }
  }
  const [, engineId, rest] = /^(?:kept\/)?engine:([^|]+)\|(.*)$/s.exec(key) ?? [];
  return engineId === undefined || rest === undefined ? null : { engineId, rest };
}

/** A sheet's own key: its engine, its bot if it is one's, and what it is about. */
function sheetOf(key: string, homes: readonly Home[]): string {
  try {
    const [engineId, botId, kind] = JSON.parse(key) as unknown[];
    if (!String(kind).includes("routine")) return "a bot team";
    const bot = homeOf(String(engineId), homes)?.bots.find(({ id }) => id === botId);
    const name = bot && noticeName(bot.name);
    return name ? `a routine for ${name}` : "a routine";
  } catch {
    return UNLISTED;
  }
}

function placeOf(key: string, homes: readonly Home[]): string {
  if (key === "kept/theme-question") return "Studio";
  if (key === "suggested-bot") return "New bot";
  if (key.startsWith("sheet ")) return sheetOf(key.slice("sheet ".length), homes);
  const parts = partsOf(key);
  if (!parts) return UNLISTED;
  const { engineId, rest } = parts;
  // A routine's copy for the next start, which the storage didn't take.
  if (rest.startsWith("routine-form|")) return sheetOf(rest.slice("routine-form|".length), homes);
  if (/^new-bot(?:\||$)/.test(rest)) return "New bot";
  if (rest === "new-app") return "New app";
  const home = homeOf(engineId, homes);
  const page = SETTINGS.exec(rest)?.[1];
  for (const bot of home?.bots ?? []) {
    const name = noticeName(bot.name) ?? "a bot";
    if (page === bot.id) return `${name}'s settings`;
    const isAt = (task: string) => `${rest}|`.startsWith(`${task}|`);
    const task = home!.tasksByBot[bot.id]?.find((each) => isAt(each.key));
    const title = task && !task.isMain ? noticeName(task.title) : null;
    if (title) return `${name}'s task “${title}”`;
    if (task || isAt(mainTaskKey(bot.id))) return `${name}'s main task`;
  }
  return UNLISTED;
}

export function lostWords(keys: readonly string[], state: Listed | null): LostWords {
  const homes: Home[] =
    state?.botHomes ??
    (state
      ? [{ gatewayId: state.connection.gatewayId, bots: state.bots, tasksByBot: state.tasksByBot }]
      : []);
  return new Map(
    keys.map((key) => [
      key,
      key.startsWith(RECORDING_DRAFT)
        ? waitingRecording(key.slice(RECORDING_DRAFT.length), state)
        : placeOf(key, homes),
    ]),
  );
}

/** "They're in Otto's main task, New bot, Studio and 2 more." */
export function whereLost(lost: LostWords): string {
  const places = [...new Set(lost.values())];
  const all = places.length <= 3 ? places : [...places.slice(0, 3), `${places.length - 3} more`];
  const last = all.at(-1);
  return `They're in ${all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${last}` : last}.`;
}
