// Beside a draft's words, the skill or command chosen from "/" for it, whose name is no longer among
// the words: kept the same way and as long as they are, in the draft of its own task.
import type { MenuRow } from "@clawtrate/core";
import { onDropped } from "./kept-drafts.ts";

/** Each draft's chips as last read or written here, and what storage held then. */
const draftChips = new Map<string, { raw: string | null; chips: readonly MenuRow[] }>();
const keptAt = (key: string) => `clawtrate.draft-chips.${key}`;
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(keptAt(key));
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
    return null;
  }
};

/** What a chip shows and sends, which is all that is kept of it. */
const isChip = (value: unknown): value is Pick<MenuRow, "kind" | "name" | "insert"> => {
  const { kind, name, insert } = (value ?? {}) as Partial<Record<keyof MenuRow, unknown>>;
  return typeof kind === "string" && typeof name === "string" && typeof insert === "string";
};
function parsed(raw: string | null): MenuRow[] {
  try {
    const kept: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(kept)) return [];
    return kept
      .filter(isChip)
      .map(({ kind, name, insert }) => ({ kind, name, insert, description: null }));
  } catch {
    return [];
  }
}

/**
 * The draft's chips, the same ones at every read until they are written again, here or in another
 * window on the same draft. Then the other window's are read, and those chosen here that storage
 * doesn't have, such as one it had no room for, stay beside them.
 */
export function readDraftChips(key: string): readonly MenuRow[] {
  const raw = stored(key);
  const here = draftChips.get(key);
  if (here?.raw === raw) return here.chips;
  const theirs = parsed(raw);
  const known = new Set([...parsed(here?.raw ?? null), ...theirs].map(({ insert }) => insert));
  const mine = here?.chips.filter(({ insert }) => !known.has(insert)) ?? [];
  const chips = [...theirs, ...mine];
  draftChips.set(key, { raw, chips });
  return chips;
}

/** What is kept of `chips`. One on its way onto the task waits for an answer that only this page gets. */
const keptOf = (chips: readonly MenuRow[]): string | null => {
  const kept = chips
    .filter((chip) => !chip.attach)
    .map(({ kind, name, insert }) => ({ kind, name, insert }));
  return kept.length > 0 ? JSON.stringify(kept) : null;
};
/** The name the chips of `key` are kept under, and `chips` as they are kept there. */
export const chipsPart = (key: string, chips: readonly MenuRow[]) =>
  [keptAt(key), keptOf(chips)] as const;
/** Lets go of the chips read here. Another window's stay, where storage had no room for these. */
export function letGoChips(key: string): void {
  if (keptOf(parsed(stored(key))) === keptOf(readDraftChips(key))) writeDraftChips(key, []);
  else draftChips.delete(key);
}

export function writeDraftChips(key: string, chips: readonly MenuRow[]): void {
  try {
    const kept = keptOf(chips);
    if (kept !== null) localStorage.setItem(keptAt(key), kept);
    else localStorage.removeItem(keptAt(key));
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
  }
  draftChips.set(key, { raw: stored(key), chips });
}

onDropped((which) => {
  for (const key of [...draftChips.keys()]) if (which(key)) draftChips.delete(key);
});
