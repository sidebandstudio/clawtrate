// A second copy of what is typed and not sent, in a small file of the app's own (#6853). Chromium
// deletes a page's storage when it can't open it at a start, and begins an empty one: the words in
// it would be gone for good. The page says each change it makes there (`draft-copy.ts` in
// packages/ui), and the next start gives them back to a storage that isn't the one they came from. Both have an id.
// The themes a person made and the one in use are in it too (#6863).
import {
  isCopied,
  isStoredAppWrite,
  isThemeEntry,
  losesTheme,
  type CopiedTheme,
  type DraftChange,
  type DraftCopy,
  type DraftCopyHost,
  type DraftCopyState,
} from "@clawtrate/core";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { KEPT_FILE_MS } from "../host/waiting-files.ts";
import { typedOnDisk } from "./typed-on-disk.ts";

const NAME = "words";
/** One that couldn't be read, or that the page had no room for: put by under this name and its time, for as long as a file is kept. */
const ASIDE = "words.aside-";
/** As much as a page's storage holds, in characters. */
const MAX_CHARS = 5 * 1024 * 1024;
/** Which question a draft answered, as versions before #6864 kept it apart from the words. Nothing reads it now. */
const RETIRED = "clawtrate.draft-answers.";
/**
 * Entries with a list of their own in the file, for 0.2.256: it takes none of the drafts when one has
 * a name it doesn't know. 0.2.257 wrote `unreadFiles` among the drafts, and it is read there too.
 */
const APART: Record<string, (name: string) => boolean> = {
  themes: isThemeEntry,
  unreadFiles: (name) => name.startsWith("clawtrate.draft-unread-files."),
};
/** How soon a write that failed is tried again. */
const AGAIN_MS = 5_000;
/** How often, and how many times, a start looks again at a file another program holds. */
const LOOK_MS = 200;
const LOOKS = 5;

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? "";
const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

type Receipt = NonNullable<DraftChange["only"]>;
function receiptOf(name: unknown, value: unknown): boolean {
  const { token, prior } = (value ?? {}) as Partial<Receipt>;
  return (
    typeof name === "string" &&
    isStoredAppWrite(name) &&
    typeof token === "string" &&
    (prior === undefined || typeof prior === "string")
  );
}

/** What one step of the page changed, as it says it; null for anything else. */
export function draftChangesOf(raw: unknown): DraftChange[] | null {
  if (!Array.isArray(raw)) return null;
  const isChange = (each: unknown): each is DraftChange => {
    const { name, value, only } = (each ?? {}) as Partial<Record<keyof DraftChange, unknown>>;
    return (
      typeof name === "string" &&
      isCopied(name) &&
      (only === undefined || receiptOf(name, only)) &&
      (value === null || typeof value === "string")
    );
  };
  return raw.every(isChange) ? raw : null;
}
type All = Parameters<DraftCopyHost["draftsAre"]>[0];
/** All of them at once, as a page says them as it starts; null for anything else. */
export function allDraftsOf(raw: unknown): All | null {
  const { id, drafts, aside, only } = (raw ?? {}) as Partial<Record<keyof All, unknown>>;
  if ((id !== null && typeof id !== "string") || !Array.isArray(drafts)) return null;
  const isEntry = (each: unknown): each is [string, string] =>
    Array.isArray(each) &&
    typeof each[0] === "string" &&
    isCopied(each[0]) &&
    typeof each[1] === "string";
  if (!drafts.every(isEntry)) return null;
  if (
    only !== undefined &&
    (!Array.isArray(only) || !only.every((row) => Array.isArray(row) && receiptOf(row[0], row[1])))
  )
    return null;
  return { id, drafts, aside: aside === true, ...(only && { only }) };
}

/** What the file says; null for one that isn't whole. What is `RETIRED` is left out. */
function parsed(text: string): DraftCopy | null {
  const end = text.indexOf("\n");
  try {
    const { sha256 } = JSON.parse(text.slice(0, end)) as { sha256?: unknown };
    const body = text.slice(end + 1);
    if (sha256 !== digestOf(body)) return null;
    const raw = JSON.parse(body) as { drafts: unknown[] } & Record<string, unknown[] | undefined>;
    const isKept = (each: unknown) =>
      !(Array.isArray(each) && typeof each[0] === "string" && each[0].startsWith(RETIRED));
    const apart = Object.keys(APART).flatMap((list) => raw[list] ?? []);
    const drafts = [...raw.drafts.filter(isKept), ...apart];
    const all = allDraftsOf({ ...raw, drafts });
    return all && all.id !== null
      ? { id: all.id, drafts: all.drafts, ...(all.only && { only: all.only }) }
      : null;
  } catch {
    return null;
  }
}

export type UnsentWords = ReturnType<typeof unsentWords>;

/**
 * The copy in the folder `dir`. `told` hears its state (`onDraftCopyState`).
 * Every write is made in one step of the main process, so the last one before the app ends is the
 * latest: the file is only words, written once a second at most but for what was sent or deleted.
 */
export function unsentWords(dir: string, told: (state: DraftCopyState) => void) {
  const path = join(dir, NAME);
  const next = `${path}.next`;
  /** What the page's storage has now, and its id: the file is written as this. */
  let id: string | null = null;
  const drafts = new Map<string, string>();
  const only = new Map<string, Receipt>();
  const snapshot = () => ({ id, drafts: [...drafts], ...(only.size && { only: [...only] }) });
  /** The app entries it holds, for the page to know which are safe there. */
  const copied = () => only.size > 0 && { copied: [...only.values()].map(({ token }) => token) };
  let dirty = false;
  let state: DraftCopyState = { id: null, full: false };
  /** The file there holds something that was sent, emptied or deleted since. */
  let isStale = false;
  /** The file there is put by before another takes its place. */
  let putsBy = false;
  /** It is held by another program, such as a virus scanner, and may be read in a moment. */
  let isHeld = false;
  let again: ReturnType<typeof setTimeout> | undefined;

  const say = (now: DraftCopyState) => {
    if (
      now.id === state.id &&
      now.full === state.full &&
      JSON.stringify(now.copied) === JSON.stringify(state.copied)
    )
      return;
    told((state = now));
  };
  const read = () => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      putsBy = isHeld = codeOf(error) !== "ENOENT";
      return;
    }
    isHeld = false;
    const copy = parsed(text);
    putsBy = copy === null;
    if (copy === null) return;
    ({ id } = copy);
    for (const [name, token] of copy.only ?? []) only.set(name, token);
    state = { ...state, id, ...copied() };
    for (const [name, value] of copy.drafts) drafts.set(name, value);
  };
  const putBy = () => {
    try {
      renameSync(path, join(dir, `${ASIDE}${Date.now()}`));
    } catch (error) {
      // Still held by another program: nothing is written over it.
      if (codeOf(error) !== "ENOENT") throw error;
    }
    putsBy = false;
  };
  /** The file as it is to be now. */
  const fileText = () => {
    const rest = new Map(drafts);
    const apart: Record<string, [string, string][]> = {};
    for (const [list, isIts] of Object.entries(APART)) {
      const its = [...rest].filter(([name]) => isIts(name));
      if (its.length > 0) apart[list] = its;
      for (const [name] of its) rest.delete(name);
    }
    const body = JSON.stringify({ ...snapshot(), drafts: [...rest], ...apart });
    if (body.length > 2 * MAX_CHARS) throw new Error("More than a page keeps");
    return `${JSON.stringify({ sha256: digestOf(body) })}\n${body}`;
  };
  /**
   * Whether the file is exactly that, by its bytes as they are read now: one that was read or written
   * before may have changed. What a write cut short left beside it goes, as with a write.
   */
  const isWritten = () => {
    try {
      if (putsBy || !readFileSync(path).equals(Buffer.from(fileText()))) return false;
      rmSync(next, { force: true });
      return true;
    } catch {
      return false;
    }
  };
  /**
   * Whether a start that reads the file again would send an entry of an app that only it had, and
   * that was saved, refused or discarded since.
   */
  const sendsAgain = () => {
    const copy = parsed(readFileSync(path, "utf8"));
    const there = new Map(copy?.drafts);
    return copy?.only?.some(([name]) => drafts.get(name) !== there.get(name)) === true;
  };
  const write = () => {
    clearTimeout(again);
    if (!dirty) return;
    try {
      const text = fileText();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      rmSync(next, { force: true });
      const file = openSync(next, "wx", 0o600);
      try {
        writeFileSync(file, text);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      // The old file is the only readable copy until the replacement is complete.
      if (putsBy) {
        putBy();
        say({ id: null, full: state.full });
      }
      renameSync(next, path);
      dirty = isStale = false;
      say({ id, full: false, ...copied() });
    } catch (error) {
      // The file from before is whole still, and stays while it only lacks what was typed since.
      // One that holds what was sent or deleted goes, which a full disk allows. One that is still to
      // be put by isn't this page's, and stays.
      try {
        // Put by whole it still has what nobody has seen, and no start reads it.
        if (isStale && putsBy && sendsAgain()) putBy();
      } catch {
        // Held by another program: tried again with the next write.
      }
      for (const each of isStale && !putsBy ? [path, next] : [next])
        try {
          rmSync(each, { force: true });
          if (each === path) {
            isStale = false;
            say({ id: state.id, full: state.full });
          }
        } catch {
          // Held by another program: tried again with the next write.
        }
      say({ ...state, full: ["ENOSPC", "EDQUOT"].includes(codeOf(error)) });
      again = setTimeout(write, AGAIN_MS);
    }
  };
  const later = typedOnDisk(write);
  const set = ({ name, value, only: token }: DraftChange) => {
    if (token && value !== null) only.set(name, token);
    else only.delete(name);
    const was = drafts.get(name);
    if (value === null) drafts.delete(name);
    else drafts.set(name, value);
    if (was === undefined) return;
    // A deleted theme goes from a list that stays, and no other entry of a theme brings one back.
    if (isThemeEntry(name)) {
      if (losesTheme(name, was, value)) isStale = true;
      return;
    }
    // An app entry may now be refused. Restoring its earlier copy would send it again.
    if (value === null || (isStoredAppWrite(name) && value !== was)) isStale = true;
  };

  read();
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(ASIDE)) continue;
      const at = join(dir, name);
      if (lstatSync(at).mtimeMs < Date.now() - KEPT_FILE_MS) rmSync(at, { force: true });
    }
  } catch {
    // No folder yet, or none that can be listed: the next start looks again.
  }

  return {
    /** The theme in it, for a page's first picture, which can't wait; null when there is none. */
    theme(): CopiedTheme | null {
      if (isHeld && id === null) read();
      if (id === null || ![...drafts.keys()].some(isThemeEntry)) return null;
      const of = (key: string) => drafts.get(`clawtrate.${key}`) ?? null;
      return { id, theme: of("theme"), paint: of("paint") };
    },
    /** What a page that starts may take; null when nothing was ever kept, or it can't be read. */
    async copy(): Promise<DraftCopy | null> {
      for (let left = LOOKS; isHeld && id === null && left > 0; left -= 1) {
        await new Promise((done) => setTimeout(done, LOOK_MS));
        if (id === null) read();
      }
      return id === null ? null : { ...snapshot(), id };
    },
    /** What the page has as it starts. */
    replace(all: All): void {
      const names = new Set(all.drafts.map(([name]) => name));
      if (all.aside) {
        // Nobody has seen it: it is put by whole, and is no copy of this page's storage.
        putsBy = true;
        drafts.clear();
        only.clear();
        state = { ...state, id: null };
      }
      for (const name of [...drafts.keys()]) if (!names.has(name)) set({ name, value: null });
      for (const [name, value] of all.drafts) set({ name, value });
      for (const [name, token] of all.only ?? []) if (drafts.has(name)) only.set(name, token);
      id = all.id ?? randomUUID();
      dirty = !isWritten();
      if (!dirty) {
        isStale = false;
        state = { id, full: false, ...copied() };
      }
      later.now();
      told(state);
    },
    /** The page changed these. What it sent, emptied or deleted, or is sending, is written at once. */
    change(changes: readonly DraftChange[], atOnce: boolean): void {
      // Of a storage that never said which it is.
      if (id === null) return;
      for (const each of changes) set(each);
      dirty = true;
      if (atOnce || isStale) later.now();
      else later.written();
    },
    /** The app is about to end. */
    now: () => later.now(),
  };
}
