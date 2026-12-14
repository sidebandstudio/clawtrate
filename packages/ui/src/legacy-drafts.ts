// Drafts an older build kept per address and task (`clawtrate.draft.<url>|<task>`, and the tasks
// linked in them under `clawtrate.draft-tasks.`), with no engine named. On the engine a draft now
// belongs to the engine by its verified id (#2569). An old draft moves there only where its owner is
// proven by what was kept before this build first ran: a machine's kept view names its engine, the
// address its drafts were kept under, and the tasks it listed. Anywhere else, This Mac included,
// the old entries stay as they are, untouched and not shown. Nothing is ever sent from them.
//
// The words and the linked tasks are one draft: moved together or not at all, never mixed with a
// newer draft of the engine's own, and decided once, so a draft cleared or sent later never comes
// back from the old entries.

/** The browser storage the drafts live in, as far as moving one needs it. */
export type DraftStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const WORDS = "clawtrate.draft.";
const LINKED = "clawtrate.draft-tasks.";
/** An old draft already decided (moved, or left for a newer one): never looked at again. */
const DECIDED = "clawtrate.draft-decided.";
/** When this build first kept drafts per engine: a kept view written since proves nothing old. */
export const SINCE = "clawtrate.drafts-per-engine-since";
/** Its value once adoption has ended on this device: earlier than any kept view. */
const CLOSED = "1";

/**
 * Where a chat's drafts are kept. On the engine: the engine by its verified id, or the one its kept
 * view names before the welcome, never its address, so another engine at the same address never
 * sees them and the same engine at a new address still does (#2559); none while no engine is
 * known. On a gateway: its address.
 */
export function draftScopeOf(connection: {
  engine?: true;
  gatewayId: string | null;
  gatewayUrl: string | null;
  saved?: { url: string | null; engineId?: string | null };
}): string | null {
  const { saved } = connection;
  if (connection.engine !== true) return connection.gatewayUrl ?? saved?.url ?? null;
  const engineId = connection.gatewayId ?? saved?.engineId;
  return engineId ? `engine:${engineId}` : null;
}

/** When drafts were first kept per engine here, written the first time it is asked. */
export function perEngineSince(storage: DraftStorage, now: number): number {
  const kept = Number(storage.getItem(SINCE));
  if (Number.isFinite(kept) && kept > 0) return kept;
  storage.setItem(SINCE, String(now));
  return now;
}

/**
 * The old address a draft of `task` was kept under, when its owner is proven: a machine's kept view
 * shows (`saved`), written before drafts were kept per engine here (`since`), naming its engine and
 * its drafts' address and listing `task`; and the engine this connection names, if any yet, is that
 * one. Null otherwise, This Mac's own engine included: it keeps no view.
 */
export function provenLegacyScope(
  connection: {
    engine?: true;
    gatewayId: string | null;
    saved?: { at: number; url: string | null; engineId?: string | null; covers?: string[] };
  },
  task: string,
  since: number,
): { url: string; engineId: string } | null {
  const { saved } = connection;
  if (connection.engine !== true || !saved?.url || !saved.engineId) return null;
  if (connection.gatewayId !== null && connection.gatewayId !== saved.engineId) return null;
  if (!(saved.at < since) || !saved.covers?.includes(task)) return null;
  return { url: saved.url, engineId: saved.engineId };
}

/**
 * Records that the old draft `from` is decided, read back; false when that can't be kept. Then no
 * old draft is ever moved again on this device (`closeAdoption`): a full store never brings one back.
 */
function decide(storage: DraftStorage, from: string, to: string): boolean {
  try {
    storage.setItem(`${DECIDED}${from}`, to);
    if (storage.getItem(`${DECIDED}${from}`) === to) return true;
  } catch {
    // Falls through to closing adoption.
  }
  closeAdoption(storage);
  return false;
}

/**
 * Ends adoption on this device: the start of per-engine drafts is set to the earliest time, which no
 * kept view is older than, so none proves an old draft again. A shorter value than the one it
 * replaces, so a full store still takes it. The old entries stay as they are.
 */
function closeAdoption(storage: DraftStorage): void {
  try {
    storage.setItem(SINCE, CLOSED);
  } catch {
    // Nothing more can be written: nothing more is moved either, as nothing is decided.
  }
}

/**
 * Moves the old draft `from` (an address and task) to `to` (an engine and task), its words and
 * linked tasks together:
 * - decided before: nothing;
 * - any part of a draft already under `to`: that draft stays whole, the old one stays as it is, and
 *   it is decided, so it never comes back after that draft is cleared or sent;
 * - otherwise written, read back, and only then decided and the old entries removed. A write that
 *   fails or doesn't read back takes back what it wrote and leaves the old draft as it is.
 */
export function adoptLegacyDraft(
  storage: DraftStorage,
  from: string,
  to: string,
): "none" | "moved" | "kept" {
  try {
    // Adoption ended on this device (`closeAdoption`), or this one decided: nothing more moves.
    if (storage.getItem(SINCE) === CLOSED) return "none";
    if (storage.getItem(`${DECIDED}${from}`) !== null) return "none";
    const words = storage.getItem(`${WORDS}${from}`);
    const linked = storage.getItem(`${LINKED}${from}`);
    if (words === null && linked === null) return "none";
    if (storage.getItem(`${WORDS}${to}`) !== null || storage.getItem(`${LINKED}${to}`) !== null) {
      decide(storage, from, to);
      return "kept";
    }
    const parts = [
      [WORDS, words],
      [LINKED, linked],
    ].filter((part): part is [string, string] => part[1] !== null);
    const takeBack = () => {
      for (const [family] of parts) {
        try {
          storage.removeItem(`${family}${to}`);
        } catch {
          // What can't be taken back is the engine's own draft now; the old one stays as it is.
        }
      }
    };
    try {
      for (const [family, value] of parts) storage.setItem(`${family}${to}`, value);
      for (const [family, value] of parts)
        if (storage.getItem(`${family}${to}`) !== value) throw new Error("not written");
    } catch {
      takeBack();
      return "kept";
    }
    // Not shown unless it is decided for good: a copy without its record would come back after a
    // clear.
    if (!decide(storage, from, to)) {
      takeBack();
      return "kept";
    }
    for (const [family] of parts) {
      try {
        storage.removeItem(`${family}${from}`);
      } catch {
        // Decided: an old entry left behind is never read again.
      }
    }
    return "moved";
  } catch {
    return "kept";
  }
}
