// What was changed in a sheet and neither saved nor discarded (#5912). A way out the person takes in
// the sheet asks first. Something else can close it too: a notification, a shortcut, another computer
// coming into use. Then the sheet is there again, as it was left, when it next opens for the same
// thing. Kept until the app quits, by engine, bot and what the sheet is about. A restart would lose
// it, so an update that installs by itself waits for it as for other words typed here.
import { MAX_BOTS, type ClawtrateState } from "@clawtrate/core";
import { useEffect, useRef } from "react";
import { holdWords } from "./unsent-here.ts";

/** The question before a sheet closes with changes that aren't saved, as a routine's asks it. */
export const DISCARD_WORDS = {
  title: "Discard changes?",
  action: "Discard",
  cancel: "Keep editing",
} as const;

const kept = new Map<string, unknown>();

/** What a sheet is kept under; `botId` is null for one that is no single bot's. */
export const sheetKey = (engineId: string, botId: string | null, ...about: string[]): string =>
  JSON.stringify([engineId, botId, ...about]);

export const keptSheet = <T>(key: string): T | null => (kept.get(key) as T | undefined) ?? null;

/** Keeps the sheet as it is now; null once it holds nothing that isn't saved, or it was discarded. */
export function keepSheet(key: string, held: unknown): void {
  if (held === null) kept.delete(key);
  else kept.set(key, held);
  holdWords(`sheet ${key}`, held !== null);
}

/**
 * Keeps a drawn sheet as it is, `held`, until what this gives is called: it was sent or cancelled.
 * After that it can still be drawn before it goes. With no engine's id there is no key.
 */
export function useKeptSheet(key: string | null, held: unknown): () => void {
  const isOver = useRef(false);
  useEffect(() => {
    if (key !== null && !isOver.current) keepSheet(key, held);
  });
  return () => {
    isOver.current = true;
    if (key !== null) keepSheet(key, null);
  };
}

type Key = [engineId: string, botId: string | null, kind: string, id: string];
function forget(gone: (...key: Key) => boolean): void {
  for (const key of [...kept.keys()]) if (gone(...(JSON.parse(key) as Key))) keepSheet(key, null);
}

/** The computer was removed: what was left in its sheets goes too. */
export const forgetSheets = (engineId: string): void => forget((on) => on === engineId);

/** So does what was left in the sheet of a bot, team or routine that its engine doesn't have any more. */
export function forgetRemovedSheets(state: ClawtrateState): void {
  const { connection, discovery, bots, botTeams, routines } = state;
  const { gatewayId } = connection;
  if (gatewayId === null || connection.status !== "connected" || connection.saved) return;
  // The last one removed is named still once Undo has brought it back.
  const removed = routines.routines.some((routine) => routine.id === routines.removed?.id)
    ? null
    : routines.removed;
  // A list cut at its bound doesn't say a bot past it is gone.
  const listed = discovery.botsRead?.gatewayId === gatewayId && bots.length < MAX_BOTS;
  forget(
    (on, botId, kind, id) =>
      on === gatewayId &&
      ((botId !== null && listed && !bots.some((bot) => bot.id === botId)) ||
        (kind === "routine" && removed?.id === id) ||
        (kind === "team" && botTeams !== undefined && !botTeams.some((team) => team.id === id))),
  );
}
