// The arrangement this phone keeps for a gateway that keeps none for it (F-014, F-027): where
// `users.prefs` answers `no_durable_identity` (a shared token), or on a read-only connection whose
// gateway holds none yet, as the desktop keeps its own (`packages/ui/src/roster.ts`). Each is kept
// under the gateway's identity, so one gateway's never shows on another, and nothing is kept before
// the gateway has named itself. A change is made as the desktop's own store makes it, and kept
// before it shows, so one this phone couldn't keep says so. It is no credential, so it is kept in
// the phone's settings beside what it read (`reads.ts`), for as many gateways; Use another gateway
// forgets them, as it forgets the drafts.

import {
  applySidebarChange,
  MAX_SIDEBAR_BOTS,
  parseSidebar,
  SidebarFullError,
  type SidebarChange,
  type SidebarPrefs,
} from "@clawtrate/core";
import { MAX_READ_GATEWAYS, MAX_READ_KEY_CHARS, type ReadsStore } from "./reads.ts";

/** Where the arrangements are kept on this device. */
export const ARRANGEMENTS_KEY = "clawtrate.arrangements";

/** Why a change to this phone's own arrangement didn't happen: its settings didn't take it. */
export const NOT_SAVED = "This iPhone couldn't save it.";

/**
 * A change to this phone's own, as the desktop's own store makes it (`applyLocal` in
 * packages/ui/src/roster.ts): a hidden bot keeps its pin and its place, for Unhide. Otherwise
 * core's, bounded as the gateway's store bounds it, and a Hide past that bound is refused rather
 * than dropped.
 */
function applyOwnChange(prefs: SidebarPrefs, change: SidebarChange): SidebarPrefs {
  if (change.op !== "hide") return applySidebarChange(prefs, change);
  if (
    change.hidden &&
    !prefs.hidden.includes(change.botId) &&
    prefs.hidden.length >= MAX_SIDEBAR_BOTS
  )
    throw new SidebarFullError(`At most ${MAX_SIDEBAR_BOTS} bots can be hidden.`);
  return { ...applySidebarChange(prefs, change), pins: prefs.pins };
}

/** Each gateway's arrangement, and when it was last changed (this device's clock, only to order). */
type Kept = Record<string, { usedAt: number; prefs: SidebarPrefs }>;

export type Arrangements = {
  /** The arrangement kept for a gateway; null with none kept, or before the gateway is named. */
  get(gatewayId: string | null): SidebarPrefs | null;
  /** Apply a change to a gateway's arrangement; throws, changing nothing, if refused or not kept. */
  change(gatewayId: string, change: SidebarChange): void;
  /** Forget every gateway's arrangement. */
  forget(): void;
  /** Called after each change to what `get` gives. */
  subscribe(listener: () => void): () => void;
};

const fits = (key: string) => key.length > 0 && key.length <= MAX_READ_KEY_CHARS;

/** The arrangements kept on this device, read field by field, each as core reads the gateway's. */
export function loadArrangements(store: ReadsStore): Kept {
  let parsed: unknown;
  try {
    parsed = JSON.parse(store.get(ARRANGEMENTS_KEY) ?? "{}");
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const kept: Kept = {};
  for (const [gatewayId, value] of Object.entries(parsed)) {
    const { usedAt, prefs } = (value ?? {}) as { usedAt?: unknown; prefs?: unknown };
    if (!fits(gatewayId) || typeof usedAt !== "number" || !Number.isFinite(usedAt)) continue;
    kept[gatewayId] = { usedAt, prefs: parseSidebar(prefs) };
  }
  return newest(kept);
}

/** At most `MAX_READ_GATEWAYS`, the most recently changed kept. */
function newest(kept: Kept): Kept {
  const gateways = Object.entries(kept);
  if (gateways.length <= MAX_READ_GATEWAYS) return kept;
  gateways.sort((a, b) => b[1].usedAt - a[1].usedAt);
  return Object.fromEntries(gateways.slice(0, MAX_READ_GATEWAYS));
}

export function createArrangements(store: ReadsStore, clock = Date.now): Arrangements {
  let kept = loadArrangements(store);
  const listeners = new Set<() => void>();
  const show = (next: Kept) => {
    kept = next;
    for (const listener of listeners) listener();
  };
  return {
    get: (gatewayId) => (gatewayId === null ? null : (kept[gatewayId]?.prefs ?? null)),
    change: (gatewayId, change) => {
      if (!fits(gatewayId)) return;
      const prefs = applyOwnChange(kept[gatewayId]?.prefs ?? parseSidebar({}), change);
      const next = newest({ ...kept, [gatewayId]: { usedAt: clock(), prefs } });
      try {
        store.set(ARRANGEMENTS_KEY, JSON.stringify(next));
      } catch {
        throw new Error(NOT_SAVED);
      }
      show(next);
    },
    forget: () => {
      try {
        store.set(ARRANGEMENTS_KEY, "{}");
      } catch {
        // Gone from this launch; the next forget or change writes over it.
      }
      show({});
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
