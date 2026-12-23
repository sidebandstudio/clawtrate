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
const storage = () => (globalThis as { localStorage?: Kept }).localStorage!;
export function readDraft(key: string): string {
  if (drafts.has(key)) return drafts.get(key)!;
  try {
    return storage().getItem(`clawtrate.draft.${key}`) ?? "";
  } catch {
    return "";
  }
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
 */
export function writeDraft(key: string, text: string, secret = false): void {
  drafts.set(key, text);
  const memoryOnly = secret || (unkept.get(key) ?? Infinity) < Infinity;
  let since = memoryOnly && text ? Date.now() : 0;
  try {
    if (text && !memoryOnly) storage().setItem(`clawtrate.draft.${key}`, text);
    else storage().removeItem(`clawtrate.draft.${key}`);
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
    if (text && !memoryOnly) since = Infinity;
  }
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
