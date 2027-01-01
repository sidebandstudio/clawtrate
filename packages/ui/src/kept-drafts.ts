import { dropEntry, extraEntries } from "./apps/entry-copy.ts";

// Drafts are the person's unsent words: kept per gateway and task for this
// viewer, in memory and, where the browser allows it, across reloads.
const drafts = new Map<string, string>();
export type Kept = {
  readonly length: number;
  key(at: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
/** The browser's storage. The iPhone app reads a page's notes through here and has none: it throws. */
export const storage = () => (globalThis as { localStorage?: Kept }).localStorage!;
export function readDraft(key: string): string {
  return drafts.get(key) ?? mine.get(key) ?? keptDraft(key);
}

// A message box's draft is one value, written at once: what its words are for, then the words (#6864).
// Written apart, an app that ended between the two left one window's words with the question another
// window's were for. It has a name of its own, so no words an older build kept can pass for it, and an
// older build shows none of it.
/** How a message box's draft is named in the browser's storage, before its key. */
export const ENTRY = "clawtrate.draft-entry.";
/** The name of every other draft, and of a message box's from an older build: its words alone. */
const WORDS_ALONE = "clawtrate.draft.";
/** The words of a draft, and the question they answer, by id; null for a message. */
export type DraftEntry = { words: string; answers: string | null; sent?: true };
/** After what an answer is for, once it was sent. An older build reads past a space. */
const SENT = " ";
/** A draft as it is kept. Its first line says what it answers, so its words can say nothing of that. */
export const entryValue = (words: string, answers: string | null, sent = false): string =>
  `${JSON.stringify(answers)}${sent ? SENT : ""}\n${words}`;
export function entryOf(value: string): DraftEntry {
  const end = value.indexOf("\n");
  try {
    const answers: unknown = JSON.parse(value.slice(0, end));
    if (end > 0 && (answers === null || typeof answers === "string"))
      return {
        ...{ words: value.slice(end + 1), answers },
        ...(answers !== null && value.startsWith(SENT, end - 1) && { sent: true }),
      };
  } catch {
    // Not as it was written: a message.
  }
  return { words: value, answers: null };
}
/**
 * What the browser keeps for `key`, another window's too. Words an older build kept are a message.
 * They stand beside an entry where an older build ran since, or the app ended in `takeIn`. Nothing
 * says then what the entry was for, so all of it is a message, with nothing of either left out.
 */
export function keptEntry(key: string): DraftEntry {
  try {
    const value = storage().getItem(ENTRY + key);
    const alone = storage().getItem(WORDS_ALONE + key);
    if (value === null) return { words: alone ?? "", answers: null };
    const entry = entryOf(value);
    if (alone === null) return entry;
    const holds = `\n${entry.words}\n`.includes(`\n${alone}\n`);
    return { words: holds ? entry.words : both(entry.words, alone), answers: null };
  } catch {
    return { words: "", answers: null };
  }
}
/**
 * Of each message box, what this window had the browser keep, words and what they are for. Another
 * window's are told from it by either: the same words can be a message there.
 */
const ours = new Map<string, string>();
/**
 * Of what the browser keeps for each message box, the words that are this window's: those it had it
 * keep, or drew its box with. All else there is another window's, and stays (#5866).
 */
const mine = new Map<string, string>();
/** The box of `key` is drawn with `words`: read from the browser, unless they were typed here. */
export function drawnWith(key: string, words: string): void {
  if (!drafts.has(key)) mine.set(key, words);
  if (!choices.has(key)) choices.set(key, keptChoices(key));
}
/** The box of `key` is drawn no longer. */
export function drawnNoMore(key: string): void {
  if (drafts.has(key)) return;
  mine.delete(key);
  choices.delete(key);
}
/** All the browser keeps for `key` goes into what this window writes there next. */
export function takeOver(key: string, here = choices.get(key)): void {
  const kept = keptDraft(key);
  if (here)
    choices.set(key, kept && kept !== mine.get(key) ? togetherWith(here, keptChoices(key)) : here);
  mine.set(key, kept);
}
/** What stands above and below this window's words in `kept`. With no box drawn, all is as it read it. */
function around(key: string, kept: string): [above: string, below: string] {
  const words = mine.get(key) ?? kept;
  const at = words === "" ? -1 : `\n${kept}\n`.indexOf(`\n${words}\n`);
  if (at < 0) return [kept, ""];
  return [kept.slice(0, Math.max(0, at - 1)), kept.slice(at + words.length + 1)];
}
/** The words another window keeps beside this one's for `key`; "" for none. */
export const keptBeside = (key: string): string => both(...around(key, keptDraft(key)));
/** Whether `words` were put together with `others`, before or after them. */
const goesOn = (words: string, others: string): boolean =>
  (words.startsWith(others) && /^\s/.test(words.slice(others.length))) ||
  (words.endsWith(others) && /\s$/.test(words.slice(0, -others.length)));
/** What `words`, drawn in the box of `key`, are for: only where they are the very words kept there. */
export function drawnFor(key: string, words: string): DraftEntry {
  const kept = keptEntry(key);
  if (kept.words !== words) {
    ours.delete(key);
    return { words, answers: null };
  }
  ours.set(key, entryValue(words, kept.answers, kept.sent));
  return kept;
}
/** What this window's words at `key` are for has changed. Does nothing where others are kept there. */
export function keepAnswers(key: string, answers: string | null, sent = false): void {
  const kept = keptEntry(key);
  if (kept.words === "" || (kept.answers === answers && !!kept.sent === sent)) return;
  if (entryValue(kept.words, kept.answers, kept.sent) !== ours.get(key)) return;
  try {
    if (!sent) return putEntry(key, kept.words, answers);
    // If the mark won't fit, leave the original answer intact.
    const value = entryValue(kept.words, answers, true);
    storage().setItem(ENTRY + key, value);
    ours.set(key, value);
  } catch {
    // Storage may be full or unavailable: what is kept there stays.
  }
}
/**
 * Words an older build kept go into the entry before it is changed or removed. So wherever the app
 * ends, the draft is whole as it was or as it is now, and nothing of a message that went is left.
 */
function takeIn(key: string): void {
  if (storage().getItem(WORDS_ALONE + key) === null) return;
  // Keep the hold before an edit leaves just one entry, even if the app ends between writes.
  if (keptNeedsRecipient(key)) storage().setItem(partAt("-hand-to", key), "null");
  storage().setItem(ENTRY + key, entryValue(keptEntry(key).words, null));
  storage().removeItem(WORDS_ALONE + key);
}
/**
 * With no room for what they answer too, the words are a message. Throws where they are refused.
 * `secret`: they were set aside for one.
 */
function putEntry(key: string, words: string, answers: string | null, secret = false): void {
  try {
    takeIn(key);
  } catch (error) {
    // No room beside an older build's words: these take their place, as that build would write them,
    // and are a message. One write, so no end of the app loses either. With an entry there too, the
    // two would be read as one, so all of it stays.
    if (secret || storage().getItem(ENTRY + key) !== null) throw error;
    return storage().setItem(WORDS_ALONE + key, words);
  }
  ours.delete(key);
  try {
    storage().setItem(ENTRY + key, entryValue(words, answers));
    ours.set(key, entryValue(words, answers));
  } catch (error) {
    // What was kept there stays, all of it. Kept as a message, these are one until they change: the
    // same words may be another window's message by the time there is room.
    if (answers === null) throw error;
    storage().setItem(ENTRY + key, entryValue(words, null));
  }
}
function removeEntry(key: string): void {
  try {
    if (storage().getItem(ENTRY + key) !== null) takeIn(key);
  } catch {
    // No room to put them in one: both go, first the one that can be an answer.
  }
  for (const name of [ENTRY, WORDS_ALONE]) storage().removeItem(name + key);
  if (storage().getItem(partAt("-hand-to", key)) === "null")
    storage().removeItem(partAt("-hand-to", key));
}
/** The keys that start with `start` of the drafts kept here and in the browser. */
export function draftKeys(start: string): string[] {
  const keys = new Set(drafts.keys());
  try {
    for (let at = 0; at < storage().length; at += 1) {
      const [, key] = /^clawtrate\.draft(?:-entry)?\.(.*)$/s.exec(storage().key(at) ?? "") ?? [];
      if (key !== undefined) keys.add(key);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return [...keys].filter((key) => key.startsWith(start));
}
/** A return interrupted in another window needs the old draft before this window writes. */
let beforeWrite: ((key: string) => void) | undefined;
export function beforeDraftWrite(check: (key: string) => void): void {
  beforeWrite = check;
}

/** Two drafts for one box, one under the other. */
export const both = (first: string, then: string): string =>
  first && then ? `${first}\n${then}` : first || then;
/**
 * `secret`: for this page alone, never in the browser's storage, such as a key. A draft once
 * written so stays so until it is empty: part of the key may still be in it. `earlier`: a message
 * set aside from this draft, which the browser keeps meanwhile, ahead of what else it keeps.
 */
export function writeDraft(key: string, text: string, secret = false, earlier = ""): void {
  write(key, text, secret, earlier, (kept) => {
    if (kept) storage().setItem(WORDS_ALONE + key, kept);
    else storage().removeItem(WORDS_ALONE + key);
  });
}
/** Keep an oversized draft in this window without removing another window's stored copy. */
export function keepDraftHere(key: string, text: string): void {
  write(key, text, true, "", () => undefined);
}
/** Remove only the copy this save wrote. A newer draft can live in this window or another. */
export function removeStoredDraft(key: string, expected: string): void {
  const name = WORDS_ALONE + key;
  try {
    if (storage().getItem(name) !== expected) return;
    storage().removeItem(name);
  } catch {
    // Where removal fails, leave an empty record if this is still our copy.
    try {
      if (storage().getItem(name) === expected) storage().setItem(name, "null");
    } catch {
      // Storage refused both changes.
    }
  }
}
/** The same of a message box's draft. What the browser keeps of it answers the question `answers`. */
export function writeEntry(
  key: string,
  text: string,
  secret: boolean,
  earlier: string,
  answers: string | null,
): void {
  ours.delete(key);
  const beside = secret || isSecretDraft(key);
  const read = !drafts.has(key);
  write(key, text, secret, earlier, (words) => {
    const kept = keptEntry(key);
    // With no box drawn, what is read now is what goes in, also where storage refuses the write.
    if (!mine.has(key)) mine.set(key, kept.words);
    let [above, below] = around(key, kept.words);
    // Written from what was read here: another window's words are in them already.
    if (read && goesOn(words, both(above, below))) above = below = "";
    const others = both(above, below);
    // The same words as another window's stay when this one's go.
    const theirs = `\n${others}\n`.includes(`\n${words}\n`);
    const all = theirs || !words ? others : both(both(above, words), below);
    const own = theirs ? "" : words;
    const here = choices.get(key);
    try {
      if (here && words) saveChoices(key, here, others);
    } catch {
      // Even if the hold or the app won't fit, keep the words.
    }
    if (!all) removeEntry(key);
    else if (words && (!others || others === words)) putEntry(key, all, answers, beside);
    else if (all !== kept.words || (words && kept.answers !== answers)) {
      putEntry(key, all, words && kept.answers !== answers ? null : kept.answers, beside);
      // What this window's words are for says nothing of all of them.
      ours.delete(key);
    }
    if (!words && here?.to === "null") here.to = null;
    mine.set(key, own);
  });
}
function write(
  key: string,
  text: string,
  secret: boolean,
  earlier: string,
  keep: (kept: string) => void,
): void {
  drafts.set(key, text);
  const memoryOnly = secret || (unkept.get(key) ?? Infinity) < Infinity;
  let since = memoryOnly && text ? Date.now() : 0;
  try {
    beforeWrite?.(key);
    keep(memoryOnly ? earlier : both(earlier, text));
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
    if (!since && (text || earlier)) since = Infinity;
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
/** What is written for `key` next is for this page alone, until it is empty. */
export const keepHere = (key: string): void => void unkept.set(key, Date.now());
const unkeptReaders = new Set<() => void>();
export function onUnkept(listener: () => void): () => void {
  unkeptReaders.add(listener);
  return () => void unkeptReaders.delete(listener);
}
/** What the browser keeps of a message's draft, each part under its own name. */
const PARTS = [
  "",
  "-entry",
  "-hand-to",
  "-app",
  "-chips",
  "-tasks",
  "-files",
  "-file-order",
  "-engine-files",
  "-held-files",
  "-unread-files",
] as const;
const MOVED = [...PARTS, "-why"] as const;
const partAt = (part: (typeof MOVED)[number], key: string) => `clawtrate.draft${part}.${key}`;

/** A read-only snapshot for comparing a draft after restart. A failed read must stay a failure. */
export function storedDraftParts(key: string) {
  const store = storage();
  const [legacy, entry, ...rest] = PARTS.map((part) => store.getItem(partAt(part, key)));
  return { legacy, entry, rest: [...rest, store.getItem(`clawtrate.draft-quotes.${key}`)] };
}

/** Two versions left words for one box. Its one saved recipient can't speak for both.
 * A stored null in place of the bot means the person still has to pick one with @. */
export function keptNeedsRecipient(key: string): boolean {
  try {
    if (storage().getItem(partAt("-hand-to", key)) === "null") return true;
    const older = storage().getItem(WORDS_ALONE + key);
    if (!older) return false;
    const newer = entryOf(storage().getItem(ENTRY + key) ?? "").words;
    return !!newer && newer !== older;
  } catch {
    return false;
  }
}

// An empty id keeps this draft untagged even beside an app. Only null inherits the app.
type Choices = { to: string | null; app: string | null };
const togetherWith = (here: Choices, there: Choices): Choices => ({
  to: here.to === there.to ? here.to : "null",
  app: here.app === there.app ? here.app : "",
});
const choices = new Map<string, Choices>();
export function keptChoices(key: string): Choices {
  try {
    const to = keptNeedsRecipient(key) ? "null" : storage().getItem(partAt("-hand-to", key));
    return { to, app: storage().getItem(partAt("-app", key)) };
  } catch {
    return { to: null, app: null };
  }
}
export const draftChoices = (key: string) => choices.get(key) ?? keptChoices(key);
export const draftRecipient = (key: string) => draftChoices(key).to;
export const needsRecipient = (key: string) => draftRecipient(key) === "null";
/** Whether `value` at the entry `name` says that the person took the app out of a draft. */
export const takesAppOut = (name: string, value: string): boolean =>
  value === "" && name.startsWith(partAt("-app", ""));
export const readDraftApp = (key: string) => draftChoices(key).app;

function saveChoices(key: string, here: Choices, others: string) {
  const kept = keptChoices(key);
  const { to, app } = others ? togetherWith(here, kept) : here;
  if (to !== kept.to) {
    try {
      if (to === null) storage().removeItem(partAt("-hand-to", key));
      else storage().setItem(partAt("-hand-to", key), to);
    } catch {
      if (to !== null) storage().setItem(partAt("-hand-to", key), "null");
    }
  }
  if (app !== kept.app) {
    if (app === null) storage().removeItem(partAt("-app", key));
    else storage().setItem(partAt("-app", key), app);
  }
}
export function changeChoices(key: string, change: Partial<Choices>): void {
  const here = { ...draftChoices(key), ...change };
  choices.set(key, here);
  try {
    const others = keptBeside(key);
    if (!others || mine.get(key)) saveChoices(key, here, others);
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
  }
}
export function writeDraftApp(key: string, app: string | null): void {
  changeChoices(key, { app });
}

/** One tag covers the whole draft. Words for different apps go back together without one. */
export function returnDraftApp(key: string, app: string | undefined): void {
  const current = readDraftApp(key);
  if (current === null && app === undefined) return;
  const next = readDraft(key).trim() && current !== app ? "" : (app ?? "");
  if (current !== next) writeDraftApp(key, next);
}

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
export const keptDraft = (key: string): string => keptEntry(key).words;
/** Whether the browser keeps anything of the draft of `key`: words, or a chip, a chat or a file. */
export const holdsKept = (key: string): boolean =>
  PARTS.some((part) => storage().getItem(partAt(part, key)) !== null);
/** The same of what it holds besides words. */
export const holdsBeside = (key: string): boolean =>
  PARTS.slice(2).some((part) => storage().getItem(partAt(part, key)) !== null);
/** Whether the words at `key` are for this page alone (`secret`). */
export const isSecretDraft = (key: string): boolean => (unkept.get(key) ?? Infinity) < Infinity;
/** Whether this window wrote the words of `key` or only drew them from storage. */
export const typedHere = (key: string): boolean => drafts.has(key);
/**
 * What the message box on screen shows: another window that ends the chat ends what the browser keeps
 * of its words too, also of a draft this window has only read (`unsent-message.ts`).
 */
let onScreen = { key: "", words: "" };
export const showsWords = (key: string, words: string): void => void (onScreen = { key, words });
/** The words of `key` now: another window's where it wrote them last, else those shown here. */
export function wordsNow(key: string): string {
  const kept = unkept.has(key) ? "" : keptDraft(key);
  return kept || readDraft(key) || (onScreen.key === key ? onScreen.words : "");
}
/** The words of `key` that the browser refused are kept there after all, as another window wrote them. */
export function keptAfterAll(key: string): void {
  takeOver(key);
  if (unkept.delete(key)) for (const tell of unkeptReaders) tell();
}
/** This window holds no words of its own for `key` any more; what the browser keeps stays. */
export function letGoTyped(key: string): void {
  drafts.delete(key);
  ours.delete(key);
  mine.delete(key);
  choices.delete(key);
  if (unkept.delete(key)) for (const tell of unkeptReaders) tell();
}

// Older builds join as soon as they see words. Give them the app and recipient first.
const COPY_ORDER = new Set(["-app", "-hand-to", ...MOVED] as const);

/** A close after the arrival mark can leave part of the verified copy at the stand-in. */
export function finishMove(from: string, to: string): void {
  try {
    const store = storage();
    for (const part of MOVED) {
      const name = partAt(part, from);
      const value = store.getItem(name);
      if (value !== null && value === store.getItem(partAt(part, to))) store.removeItem(name);
    }
  } catch {
    // Already safe at the destination.
  }
}

/** Resume an exact partial copy. A different draft still goes through the usual join. */
export function moveKept(
  from: string,
  to: string,
  occupied = false,
  ...extra: (readonly [string, string])[]
): boolean | "join" {
  const added: string[] = [];
  try {
    const store = storage();
    if (!store) return occupied ? "join" : true;
    const copy = new Map<string, string | null>(extra);
    for (const part of COPY_ORDER) copy.set(partAt(part, to), store.getItem(partAt(part, from)));
    let matches = false;
    for (const [name, value] of copy) {
      const there = store.getItem(name);
      if (there === null) continue;
      if (there !== value) return "join";
      if (!extra.some(([key]) => key === name)) matches = true;
    }
    if (occupied && !matches) return "join";
    copy.set(arrivedMark(from), "1");
    for (const [name, value] of copy) {
      if (value === null || store.getItem(name) === value) continue;
      store.setItem(name, value);
      added.push(name);
      if (store.getItem(name) !== value) throw new Error("Draft copy was not saved");
    }
  } catch {
    for (const name of added.reverse()) storage().removeItem(name);
    return false;
  }
  finishMove(from, to);
  return true;
}

/** Both drafts as they were before one goes in with the other, by the draft that has both then. */
const JOINING = "clawtrate.draft-joining.";
/** Every name the browser keeps something of the draft `key` under. */
const namesOf = (key: string): string[] => [
  ...MOVED.map((part) => partAt(part, key)),
  arrivedMark(key),
  `clawtrate.draft-quotes.${key}`,
  ...storedNames(`clawtrate.draft-private-files.${key}|`),
];
/**
 * Before the draft of `from` goes in with the one of `to`, which takes many writes: keeps both as they
 * are, so a start puts them back if the app ends in between (#7926). False where there is no room for
 * that and for all the join writes: then neither may be touched.
 */
export function beginJoin(from: string, to: string): boolean {
  const name = JOINING + to;
  try {
    const store = storage();
    if (!store) return true;
    // Not put back yet.
    if (store.getItem(name) !== null) return false;
    const was = [from, to].flatMap(namesOf).flatMap((each) => {
      const value = store.getItem(each);
      return value === null ? [] : [[each, value]];
    });
    const record = JSON.stringify({ from, was });
    // Written with the room the join needs, which is free again as it begins.
    store.setItem(name, record + " ".repeat(record.length + 1000));
    store.setItem(name, record);
    if (store.getItem(name) === record) return true;
  } catch {
    // No room.
  }
  endJoin(to);
  return false;
}
/** All of both is at `to`. */
export function endJoin(to: string): void {
  try {
    storage()?.removeItem(JOINING + to);
  } catch {
    // Storage may be unavailable: then nothing is kept there.
  }
}
/**
 * The app ended in a join: both drafts are as they were, to be joined again as their chat opens. At a
 * start, before anything reads a draft or tells the host which files the drafts still name, but once
 * the second copy of drafts is back (#6853).
 */
export function undoJoins(): void {
  for (const joining of storedNames(JOINING))
    try {
      const store = storage();
      const { from, was } = JSON.parse(store.getItem(joining)!) as {
        from: string;
        was: [string, string][];
      };
      for (const name of [from, joining.slice(JOINING.length)].flatMap(namesOf))
        store.removeItem(name);
      for (const [name, value] of was) store.setItem(name, value);
      store.removeItem(joining);
    } catch {
      // It stays, for the next start.
    }
}
/** All a chat's box holds, in the order an older build has to find it. */
const WHOLE = new Set([...COPY_ORDER, "-quotes"] as const);
const wholeAt = (part: "-quotes" | (typeof MOVED)[number], key: string) =>
  `clawtrate.draft${part}.${key}`;
/** What this window holds of a draft besides its words, told that it goes with them. */
const carriers = new Set<(from: string, to: string) => void>();
export function onCarried(listener: (from: string, to: string) => void): void {
  carriers.add(listener);
}
/** What `held` has for `from` is for `to` from now on, in place of what was there. */
export function carry<T>(held: Map<string, T>, from: string, to: string): void {
  const value = held.get(from);
  held.delete(from);
  if (value === undefined) held.delete(to);
  else held.set(to, value);
}
/** What this window alone holds of the draft `from` is that of `to`. */
export function carried(from: string, to: string): void {
  for (const held of [drafts, ours, mine, choices]) carry<unknown>(held, from, to);
  const counts = unkept.has(from) || unkept.has(to);
  carry(unkept, from, to);
  for (const tell of carriers) tell(from, to);
  if (counts) for (const tell of unkeptReaders) tell();
}
/**
 * The whole draft of `from` goes to `to`, a secret answer in this window alone. One part after the
 * other, so wherever the app ends, the two hold all of it between them, and a full storage needs no
 * room for it twice. False where the storage refuses: all of it is at `from` still.
 */
export function moveDraft(from: string, to: string): boolean {
  const moved: Parameters<typeof wholeAt>[0][] = [];
  const move = (part: Parameters<typeof wholeAt>[0], here: string, there: string) => {
    const [was, now] = [wholeAt(part, here), wholeAt(part, there)];
    const value = storage().getItem(was);
    if (value === null) return;
    try {
      storage().setItem(now, value);
    } catch {
      storage().removeItem(was);
      try {
        storage().setItem(now, value);
      } catch (error) {
        storage().setItem(was, value);
        throw error;
      }
    }
    storage().removeItem(was);
  };
  try {
    beforeWrite?.(from);
    for (const part of WHOLE) {
      move(part, from, to);
      moved.push(part);
    }
  } catch {
    for (const part of moved) move(part, to, from);
    return false;
  }
  carried(from, to);
  return true;
}
/** Removes what the browser keeps of the draft of `key`. */
export function clearKept(key: string): void {
  try {
    for (const part of WHOLE) storage().removeItem(wholeAt(part, key));
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
}

/** Told which drafts were dropped, and what the browser kept of them, by its name there. */
type Dropped = (which: (key: string) => boolean, kept: ReadonlyMap<string, string>) => void;
/** Who is told: those that hold a copy of them. */
const holders = new Set<Dropped>();
export function onDropped(listener: Dropped): void {
  holders.add(listener);
}
/** Drops the drafts whose key `which` picks, a message's files and the like with its words. */
export function dropDrafts(which: (key: string) => boolean): void {
  for (const held of [drafts, ours, mine, choices, failedParts])
    for (const key of [...held.keys()]) if (which(key)) held.delete(key);
  for (const key of [...unkept.keys()]) if (which(key)) unkept.delete(key);
  for (const tell of unkeptReaders) tell();
  const dropped = new Map<string, string>();
  try {
    const kept = storage();
    const names = Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "");
    for (const name of names) {
      const [, key] = /^clawtrate\.draft(?:-[a-z-]+)?\.(.*)$/s.exec(name) ?? [];
      if (key === undefined || !which(key)) continue;
      dropped.set(name, kept.getItem(name) ?? "");
      kept.removeItem(name);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  for (const tell of holders) tell(which, dropped);
}

// Words with no page of their own to end them: a question answered on another device, or a page
// never opened again, tells nobody. They go this long after their last change at the latest.
const KEEP_WORDS_MS = 30 * 24 * 60 * 60_000;
const WORDS = "kept/";
// Only the parts this window could not store take precedence over another window's edits.
const failedParts = new Map<string, Set<string>>();
export const unkeptParts = (key: string): ReadonlySet<string> | undefined =>
  failedParts.get(WORDS + key);
/** The words kept under `key`, "" for none. */
export function keptWords(key: string, raw = readDraft(WORDS + key)): string {
  const [, at, words = ""] = /^(\d+) (.*)$/s.exec(raw) ?? [];
  if (Date.now() - Number(at) <= KEEP_WORDS_MS) return words;
  if (at !== undefined) {
    if (drafts.get(WORDS + key) === raw) discardShownWords(key);
    else removeStoredDraft(WORDS + key, `${at} ${words}`);
  }
  return "";
}
/** Keeps `words` under `key`, for 30 days at most from their last change; "" ends them. */
export function keepWords(key: string, words: string, memoryOnly = false, part?: string): void {
  const name = WORDS + key;
  if (part !== undefined || keptWords(key) !== words)
    writeDraft(name, words && `${Date.now()} ${words}`, memoryOnly);
  if (part !== undefined && unkept.get(name) === Infinity) {
    const pending = failedParts.get(name) ?? new Set<string>();
    failedParts.set(name, pending.add(part));
  } else failedParts.delete(name);
}
/** Remember exactly what this window showed, including an empty field. The timestamp
 * belongs to that copy too. Another window can keep a different answer at the same key. */
export function shownWords(key: string, shared = false): string {
  const at = WORDS + key;
  if (shared && !isSecretDraft(at)) {
    const latest = keptDraft(at);
    // Merge from storage without replacing the parts only this window could keep.
    if (failedParts.has(at)) return keptWords(key, latest);
    if (!unkept.has(at)) drafts.set(at, latest);
  } else if (!drafts.has(at)) drafts.set(at, readDraft(at));
  return keptWords(key);
}

/** Clear this window's copy and only the matching stored one. */
export function discardShownWords(key: string): void {
  const at = WORDS + key;
  const shown = drafts.get(at);
  if (shown === undefined) return;
  if (shown) removeStoredDraft(at, shown);
  drafts.set(at, "");
  failedParts.delete(at);
  keptAfterAll(at);
}

/** Whether these words were typed as a secret, even if the question is no longer shown. */
export const isSecretWords = (key: string): boolean => isSecretDraft(WORDS + key);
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

/** The names in the browser's storage that start with `start`; none where it is unavailable. */
export function storedNames(start: string): string[] {
  try {
    const kept = storage();
    return Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "").filter((name) =>
      name.startsWith(start),
    );
  } catch {
    return [];
  }
}
/** Whether words wait at `key`, in this window or, from another, in the browser. */
export const hasWords = (key: string): boolean =>
  [readDraft(key), keptDraft(key)].some((words) => words.trim() !== "");

/** How the entries start that wait for that app, or for any app of an engine. */
export const appWritesOf = (engineId: string, appId?: string): string =>
  `clawtrate.app-writes.${engineId}.${appId === undefined ? "" : `${appId}:`}`;
/** The entries waiting for that app, or for any app of an engine that was removed, go for good. */
export function forgetAppWrites(engineId: string, appId?: string): void {
  const start = appWritesOf(engineId, appId);
  for (const [name] of extraEntries()) if (name.startsWith(start)) dropEntry(name);
  try {
    const local = storage();
    const keys = Array.from({ length: local.length }, (_, i) => local.key(i));
    for (const key of keys) if (key?.startsWith(start)) local.removeItem(key);
  } catch {
    // Storage may be unavailable.
  }
}
