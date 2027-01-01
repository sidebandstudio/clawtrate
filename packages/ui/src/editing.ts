// A waiting message edited in its chat's message box (#6500). Edit takes it out of its chat, and it is
// kept here whole, as it was, until its correction is sent or Cancel puts it back. The draft that was
// in the box is set aside whole meanwhile: it is a draft as any other, kept under a key of its own
// that starts with its chat's, so it is as safe there as in the box, and goes with its chat. A second
// message edited meanwhile has the first set aside the same way.
import { useMemo, useSyncExternalStore } from "react";
import { carried, clearKept, holdsBeside, moveDraft, readDraft, storage } from "./kept-drafts.ts";
import { keptFilesOf } from "./kept-files.ts";
import { endSends, keepsCorrection, keepsSend, withoutNames, type KeptSend } from "./kept-sends.ts";
import { quotesKeptAt } from "./quotes.ts";

export type Edit = {
  /** The copy kept while it was taken out (`keepEdit`), by its id: this is in its place. */
  from: string;
  /** The message as it was, under the one id it goes back to its chat by. */
  original: KeptSend;
};
/**
 * `swap`: the box is between two drafts, in case the app ends there. "out": what was in it is on its
 * way, and is that of both keys together. "box": all of that is set aside, and what is in the box is
 * the message only. "not": it isn't. All of one length, so a full storage takes one for the other.
 */
type Edits = { edits: Edit[]; swap: "not" | "out" | "box" };

const NAME = "clawtrate.draft-editing.";
const asideAt = (home: string, level: number) => `${home}|aside-${level}`;

function editsOf(value: string | null): Edits {
  try {
    const { edits, swap = "not" } = JSON.parse(value ?? "") as Edits;
    if (edits.every(({ from, original }) => typeof from === "string" && !!original.id))
      return { edits, swap };
  } catch {
    // None, or not as it was written.
  }
  return { edits: [], swap: "not" };
}
function read(home: string): Edits {
  try {
    return editsOf(storage().getItem(NAME + home));
  } catch {
    return { edits: [], swap: "not" };
  }
}
function put(home: string, now: Edits): boolean {
  try {
    if (now.edits.length > 0) storage().setItem(NAME + home, JSON.stringify(now));
    else storage().removeItem(NAME + home);
    return true;
  } catch {
    return false;
  }
}

/** `moved`: the box holds another draft now. */
type Reader = (home: string, moved: boolean) => void;
const readers = new Set<Reader>();
export function onEditing(reader: Reader): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}
const tell: Reader = (home, moved) => {
  for (const each of [...readers]) each(home, moved);
};

/** The waiting message in the box of `home`; null for a draft. */
export const editing = (home: string): Edit | null => read(home).edits.at(-1) ?? null;
/** The message in the box of `home`, followed as it changes. */
export function useEditing(home: string): Edit | null {
  const kept = () => JSON.stringify(editing(home));
  const now = useSyncExternalStore(onEditing, kept, kept);
  return useMemo(() => JSON.parse(now) as Edit | null, [now]);
}
/** Whether anything unsent is kept at `key`: words, a file, a passage, a chip or a chat. */
export function holdsDraft(key: string): boolean {
  const [scope, task] = [key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1)];
  if (readDraft(key).trim() !== "" || keptFilesOf(scope, task).length > 0) return true;
  try {
    return quotesKeptAt(scope.replace(/^engine:/, ""), task) || holdsBeside(key);
  } catch {
    return false;
  }
}
/** The key of the draft that `edits` of them set aside last. */
const lastAside = (home: string, { edits }: Edits) => asideAt(home, edits.length - 1);
/** Whether a draft is set aside for the message in the box of `home`. */
export const draftBelow = (home: string): boolean => {
  const now = read(home);
  return now.edits.length > 0 && holdsDraft(lastAside(home, now));
};
/** Where a draft that follows its chat to `home` goes: never in with a message edited there. */
export const underEdit = (home: string): string | null =>
  editing(home) === null ? null : asideAt(home, 0);

/** Empties the box of what is edited there, and puts back what was set aside, from any step on. */
function swapBack(home: string, now: Edits): boolean {
  if (now.swap !== "out") {
    if (now.swap !== "box" && !put(home, { ...now, swap: "box" })) return false;
    clearKept(home);
    if (!put(home, { ...now, swap: "out" })) return false;
  }
  const aside = lastAside(home, now);
  return moveDraft(aside, home) && put(home, { edits: now.edits.slice(0, -1), swap: "not" });
}

/**
 * Sets the draft of `home` aside, and has `fill` put the message in its empty box. False with no
 * room for that: all is as it was.
 */
export function beginEdit(home: string, { from, original }: Edit, fill: () => boolean): boolean {
  const { edits } = read(home);
  const edit = { from, original: withoutNames(original) };
  const now: Edits = { edits: [...edits, edit], swap: "out" };
  if (!put(home, now)) return false;
  if (!moveDraft(home, lastAside(home, now))) {
    put(home, { edits, swap: "not" });
    return false;
  }
  if (!put(home, { ...now, swap: "box" })) {
    swapBack(home, now);
    return false;
  }
  if (!fill() || !put(home, { ...now, swap: "not" })) {
    swapBack(home, { ...now, swap: "box" });
    tell(home, true);
    return false;
  }
  tell(home, true);
  return true;
}
/** The message is edited no longer: what the box holds goes, and the draft set aside is back. */
export function endEdit(home: string): boolean {
  const now = read(home);
  if (now.edits.length === 0) return true;
  const ended = swapBack(home, now);
  tell(home, true);
  return ended;
}
/** As the box of `home` is first drawn: ends what the app's own end left half done. */
export function openedEdit(home: string): Edit | null {
  const now = read(home);
  const edit = now.edits.at(-1);
  if (!edit) return null;
  const { id } = edit.original;
  // Canceled, or its correction sent, with the draft still to come back.
  const over = keepsSend(id) || (keepsCorrection(home, id) && readDraft(home).trim() === "");
  if (now.swap !== "not" || over) swapBack(home, now);
  const { edits } = read(home);
  endSends(home, (send) => edits.some(({ from }) => from === send.id));
  return editing(home);
}

/** How many were edited in each box as this window last saw it. */
const seen = new Map<string, number>();
// Another window moved them: what this one holds of a draft goes with it.
globalThis.addEventListener?.("storage", ({ key, oldValue, newValue }) => {
  if (!key?.startsWith(NAME)) return;
  const home = key.slice(NAME.length);
  const [was, now] = [editsOf(oldValue), editsOf(newValue)];
  if (was.swap === "not") seen.set(home, was.edits.length);
  if (now.swap !== "not") return;
  const before = seen.get(home) ?? now.edits.length;
  seen.set(home, now.edits.length);
  const depth = now.edits.length;
  if (depth > before) carried(home, asideAt(home, before));
  if (depth < before) carried(asideAt(home, depth), home);
  tell(home, depth !== before);
});
