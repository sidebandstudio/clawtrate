// Drafts are the person's unsent words: kept per gateway and task for this
// viewer, in memory and, where the browser allows it, across reloads.
const drafts = new Map<string, string>();
type Kept = {
  readonly length: number;
  key(at: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
/** The browser's storage. The iPhone app reads a page's notes through here and has none: it throws. */
export const storage = () => (globalThis as { localStorage?: Kept }).localStorage!;
/**
 * What the browser kept for each draft as this window last read or wrote it: anything else there now
 * was put there by another window, and this one hasn't shown it.
 */
const seen = new Map<string, string>();
export function readDraft(key: string): string {
  if (drafts.has(key)) return drafts.get(key)!;
  const kept = keptDraft(key);
  seen.set(key, kept);
  return kept;
}
/**
 * Lets this window's words for `key` follow what another window has kept there since. Not words this
 * page alone holds, and not a stand-in's that another window took to its conversation: this one's go
 * there with its own box (`followDraft`). False when they stay.
 */
export function takeKept(key: string): boolean {
  if (unkept.has(key)) return false;
  const kept = keptDraft(key);
  if (seen.get(key) === kept) return true;
  if (kept === "" && draftArrived(key)) return false;
  drafts.delete(key);
  seen.set(key, kept);
  return true;
}
/**
 * The words of `key` as the last window left them, for whoever goes on to write there: what is put
 * back, taken back or heard while no box shows the draft stands beside another window's words, never
 * over them. A read that a write follows is always this one.
 */
export function latestDraft(key: string): string {
  takeKept(key);
  return readDraft(key);
}
/** The keys that start with `start` of the drafts kept here and in the browser. */
export function draftKeys(start: string): string[] {
  const keys = new Set(drafts.keys());
  try {
    for (let at = 0; at < storage().length; at += 1) {
      const [, key] = /^clawtrate\.draft\.(.*)$/s.exec(storage().key(at) ?? "") ?? [];
      if (key !== undefined) keys.add(key);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return [...keys].filter((key) => key.startsWith(start));
}
/**
 * `secret`: for this page alone, never in the browser's storage, such as a key. A draft once
 * written so stays so until it is empty: part of the key may still be in it.
 *
 * Emptying a draft never removes words of another window that this one hasn't shown: they are the
 * draft then.
 */
export function writeDraft(key: string, text: string, secret = false): void {
  const kept = keptDraft(key);
  const others = kept !== "" && kept !== (seen.get(key) ?? kept);
  if (others && text === "") {
    letGoTyped(key);
    seen.set(key, kept);
    return;
  }
  drafts.set(key, text);
  const memoryOnly = secret || (unkept.get(key) ?? Infinity) < Infinity;
  let since = memoryOnly && text ? Date.now() : 0;
  try {
    if (text && !memoryOnly) storage().setItem(`clawtrate.draft.${key}`, text);
    else if (!others) storage().removeItem(`clawtrate.draft.${key}`);
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
    if (text && !memoryOnly) since = Infinity;
  }
  const now = keptDraft(key);
  if (!others || now === text) seen.set(key, now);
  if (since === (unkept.get(key) ?? 0)) return;
  if (since) unkept.set(key, since);
  else unkept.delete(key);
  for (const tell of unkeptReaders) tell();
}
/**
 * The drafts this page alone holds, so a restart ends them, and since when: `Infinity` for one the
 * browser's storage didn't take.
 */
const unkept = new Map<string, number>();
export const unkeptDrafts = (): ReadonlyMap<string, number> => unkept;
const unkeptReaders = new Set<() => void>();
export function onUnkept(listener: () => void): () => void {
  unkeptReaders.add(listener);
  return () => void unkeptReaders.delete(listener);
}
/** What the browser keeps of a message's draft, each part under its own name. */
const PARTS = ["", "-hand-to", "-chips", "-tasks", "-files", "-engine-files"] as const;
const partAt = (part: (typeof PARTS)[number], key: string) => `clawtrate.draft${part}.${key}`;
/** Whether `name` in the browser's storage is a part of the draft `key`. */
export const partOf = (name: string, key: string): boolean =>
  PARTS.some((part) => name === partAt(part, key));
const arrivedMark = (key: string) => `clawtrate.draft-arrived.${key}`;
/** The marks the browser's storage didn't take: they hold in this window. */
const arrivedHere = new Set<string>();

/**
 * Whether the draft of the stand-in `key` went to its conversation as that arrived, in this window or
 * another: it never follows a second time.
 */
export function draftArrived(key: string): boolean {
  if (arrivedHere.has(key)) return true;
  try {
    return storage().getItem(arrivedMark(key)) !== null;
  } catch {
    return false;
  }
}
export function markArrived(key: string): void {
  if (draftArrived(key)) return;
  try {
    storage().setItem(arrivedMark(key), "1");
  } catch {
    arrivedHere.add(key);
  }
}
/** The person writes in the box of `key` again: a new draft, not decided yet. */
export function draftAnew(key: string): void {
  arrivedHere.delete(key);
  try {
    storage().removeItem(arrivedMark(key));
  } catch {
    // Storage may be unavailable: then no mark is kept there.
  }
}

/** The words the browser keeps for `key`, another window's too, "" for none. */
export function keptDraft(key: string): string {
  try {
    return storage().getItem(partAt("", key)) ?? "";
  } catch {
    return "";
  }
}
/** Whether the words at `key` are for this page alone (`secret`). */
export const isSecretDraft = (key: string): boolean => (unkept.get(key) ?? Infinity) < Infinity;
/** This window holds no words of its own for `key` any more; what the browser keeps stays. */
export function letGoTyped(key: string): void {
  drafts.delete(key);
  if (unkept.delete(key)) for (const tell of unkeptReaders) tell();
}

/**
 * Moves what the browser keeps of the draft `from` to `to` and marks it decided: all of it, or
 * nothing when storage refuses any of that (false), the draft then still where it was. Never
 * throws, also when storage doesn't take that back: a chat is drawn with it.
 */
export function moveKept(from: string, to: string): boolean {
  let store: Kept;
  let parts: (readonly [(typeof PARTS)[number], string])[];
  try {
    store = storage();
    parts = PARTS.flatMap((part) => {
      const value = store.getItem(partAt(part, from));
      return value === null ? [] : [[part, value] as const];
    });
  } catch {
    // Storage is unavailable: the draft is in this window's memory alone.
    markArrived(from);
    return true;
  }
  // The mark first, where there is room for it: another window then knows why the words go (`takeKept`).
  markArrived(from);
  try {
    // Taken away first: a full store has room for a draft once, not twice.
    for (const [part] of parts) store.removeItem(partAt(part, from));
    for (const [part, value] of parts) store.setItem(partAt(part, to), value);
    store.setItem(arrivedMark(from), "1");
    arrivedHere.delete(from);
    return true;
  } catch {
    draftAnew(from);
    for (const [part] of parts) store.removeItem(partAt(part, to));
    for (const [part, value] of parts)
      try {
        store.setItem(partAt(part, from), value);
      } catch {
        // The caller still holds it.
      }
    return false;
  }
}

/** Who is told which drafts were dropped: those that hold a copy of them. */
const holders = new Set<(which: (key: string) => boolean) => void>();
export function onDropped(listener: (which: (key: string) => boolean) => void): void {
  holders.add(listener);
}
/** Drops the drafts whose key `which` picks, a message's files and the like with its words. */
export function dropDrafts(which: (key: string) => boolean): void {
  for (const key of [...drafts.keys()]) if (which(key)) drafts.delete(key);
  for (const key of [...unkept.keys()]) if (which(key)) unkept.delete(key);
  for (const tell of unkeptReaders) tell();
  try {
    const kept = storage();
    const names = Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "");
    for (const name of names) {
      const [, key] = /^clawtrate\.draft(?:-[a-z-]+)?\.(.*)$/s.exec(name) ?? [];
      if (key !== undefined && which(key)) kept.removeItem(name);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  for (const tell of holders) tell(which);
}

// Words with no page of their own to end them: a question answered on another device, or a page
// never opened again, tells nobody. They go this long after their last change at the latest.
const KEEP_WORDS_MS = 30 * 24 * 60 * 60_000;
const WORDS = "kept/";
/** The words kept under `key`, "" for none. */
export function keptWords(key: string): string {
  const [, at, words = ""] = /^(\d+) (.*)$/s.exec(readDraft(WORDS + key)) ?? [];
  if (Date.now() - Number(at) <= KEEP_WORDS_MS) return words;
  if (at !== undefined) writeDraft(WORDS + key, "");
  return "";
}
/** Keeps `words` under `key`, for 30 days at most from their last change; "" ends them. */
export function keepWords(key: string, words: string, memoryOnly = false): void {
  if (keptWords(key) !== words)
    writeDraft(WORDS + key, words && `${Date.now()} ${words}`, memoryOnly);
}
/** The keys words are kept under. Those past their time go: read as the app opens (`Shell`). */
export const wordKeys = (): string[] =>
  draftKeys(WORDS)
    .map((key) => key.slice(WORDS.length))
    .filter((key) => keptWords(key) !== "");

/** What was typed for one engine ends with it, as its computer is removed; for one task, with it. */
export function forgetWords(engineId: string | null, taskKey?: string): void {
  if (engineId === null) return;
  const engine = `engine:${engineId}`;
  const task = taskKey === undefined ? "" : `|${taskKey}`;
  // A reply in a thread is kept by a list of the engine, the bot, the task and the message.
  const thread = `[${JSON.stringify(engine)},`;
  const inThread = taskKey === undefined ? "" : `,${JSON.stringify(taskKey)},`;
  dropDrafts(
    (key) =>
      `${key}|`.startsWith(`${engine}${task}|`) ||
      key.startsWith(`${WORDS}${engine}${task}|`) ||
      (key.startsWith(thread) && key.includes(inThread)),
  );
}
