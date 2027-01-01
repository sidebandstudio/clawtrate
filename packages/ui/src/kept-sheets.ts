// What was changed in a sheet and neither saved nor discarded (#5912). A way out the person takes in
// the sheet asks first. Something else can close it too: a notification, a shortcut, another computer
// coming into use. Then the sheet is there again, as it was left, when it next opens for the same
// thing. Routines also keep a copy over a quit. An update waits while a sheet may still have
// something only this window holds, such as files chosen for a routine.
import { MAX_ACCOUNTS, type ClawtrateState } from "@clawtrate/core";
import { useEffect, useRef } from "react";
import { draftKeys, letGoTyped, readDraft, removeStoredDraft } from "./kept-drafts.ts";
import { endRoutineDraft, routinePrefix } from "./routines/kept.ts";
import { sameShown } from "./stamp.ts";
import { holdWords } from "./unsent-here.ts";
import { allBotsListed } from "./whole-lists.ts";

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

/**
 * Keeps the sheet as it is now, which the disk may have too (`stored`); null once it holds nothing
 * that isn't saved, or it was discarded.
 */
export function keepSheet(key: string, held: unknown, stored = false): void {
  if (held === null) {
    kept.delete(key);
    const [on, , kind] = JSON.parse(key) as Key;
    if (kind === "routine" || kind === "new-routine" || kind === "team-routine")
      endRoutineDraft(on, key);
  } else kept.set(key, held);
  holdWords(`sheet ${key}`, held !== null, held !== null && stored);
}

/** An old reply can outlive the editor. The sheet and its disk copy can change independently. */
export function finishRoutineSheet(on: string, key: string, draft: object, written?: string): void {
  const at = routinePrefix(on) + key;
  if (keptSheet<{ draft: object }>(key)?.draft === draft) {
    kept.delete(key);
    holdWords(`sheet ${key}`, false);
    letGoTyped(at);
  }
  if (written) removeStoredDraft(at, written);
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
function forget(engineId: string, gone: (...key: Key) => boolean): void {
  // A draft may not have been opened at all since the last start.
  const prefix = routinePrefix(engineId);
  const keys = new Set([...kept.keys(), ...draftKeys(prefix).map((at) => at.slice(prefix.length))]);
  for (const key of keys) {
    try {
      const parts = JSON.parse(key) as Key;
      if (!Array.isArray(parts) || parts[0] !== engineId) continue;
      if (gone(...parts)) keepSheet(key, null);
      else if (parts[2] === "new-routine") {
        // The bot now chosen in New routine can differ from the one it opened on.
        const held = kept.get(key) ?? JSON.parse(readDraft(prefix + key));
        const bot = held?.draft?.botId;
        if (typeof bot === "string" && gone(engineId, bot, parts[2], parts[3]))
          keepSheet(key, null);
      }
    } catch {
      // Not a sheet this app wrote.
    }
  }
}

/** Whether something is left in a sheet of that engine. */
export const hasSheets = (engineId: string): boolean =>
  [...kept.keys()].some((key) => (JSON.parse(key) as Key)[0] === engineId) ||
  // One that was discarded while its entry couldn't be removed is there as null.
  draftKeys(routinePrefix(engineId)).some((at) => !["", "null"].includes(readDraft(at)));

/** The computer was removed: what was left in its sheets goes too. */
export const forgetSheets = (engineId: string): void => forget(engineId, () => true);

export const forgetBotSheets = (engineId: string, botId: string): void =>
  forget(engineId, (_, bot) => bot === botId);

/** So does what was left in the sheet of a bot, team or routine that its engine doesn't have any more. */
export function forgetRemovedSheets(
  state: ClawtrateState,
  mayReturn: (botId: string) => boolean = () => false,
): void {
  const { connection, bots, botTeams, routines } = state;
  const { gatewayId } = connection;
  if (gatewayId === null || connection.status !== "connected" || connection.saved) return;
  // The last one removed is named still once Undo has brought it back.
  const removed = routines.routines.some((routine) => routine.id === routines.removed?.id)
    ? null
    : routines.removed;
  const listed = allBotsListed(state);
  // A missing program can hide all its subscriptions. Require a current list that includes
  // the program's own account before dropping a rename. Add account has no id yet.
  const { accounts, readOn } = state.accounts;
  const removedAccount = (id: string) =>
    id !== "" &&
    connection.engine === true &&
    readOn !== null &&
    sameShown(readOn, connection) &&
    accounts.length < MAX_ACCOUNTS &&
    accounts.some(
      (each) => each.subscription === each.provider && id.startsWith(`${each.provider}:`),
    ) &&
    !accounts.some((each) => each.id === id);
  const complete =
    routines.status === "loaded" &&
    routines.omitted === 0 &&
    routines.listedOn === connection.hello;
  forget(gatewayId, (_, botId, kind, id) => {
    // A delete can take the bot and its routines off the list before it offers Undo.
    if (botId !== null && mayReturn(botId)) return false;
    return (
      (botId !== null && listed && !bots.some((bot) => bot.id === botId)) ||
      (kind === "routine" &&
        (removed?.id === id || (complete && !routines.routines.some((each) => each.id === id)))) ||
      (kind === "subscription-name" && removedAccount(id)) ||
      (kind === "team" && botTeams !== undefined && !botTeams.some((team) => team.id === id))
    );
  });
}
