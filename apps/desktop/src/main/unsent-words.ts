// A second copy of what is typed and not sent, in a small file of the app's own (#6853). Chromium
// deletes a page's storage when it can't open it at a start, and begins an empty one: the words in
// it would be gone for good. The page says each change it makes there (`draft-copy.ts` in
// packages/ui), and the next start gives them back where its storage is empty or older.
import {
  isCopiedDraft,
  type DraftChange,
  type DraftCopy,
  type DraftCopyState,
} from "@clawtrate/core";
import { createHash } from "node:crypto";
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
/** One that couldn't be read: put by under this name and its time, for as long as a file is kept. */
const ASIDE = "words.aside-";
/** Twice what a page's storage holds, in characters: it may not have had room for all of it. */
const MAX_CHARS = 10 * 1024 * 1024;
/** How soon a write that failed is tried again. */
const AGAIN_MS = 5_000;
/** How often, and how many times, a start looks again at a file another program holds. */
const LOOK_MS = 200;
const LOOKS = 5;

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? "";
const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function draftChangeOf(raw: unknown): DraftChange | null {
  const { name, value, count } = (raw ?? {}) as Partial<Record<keyof DraftChange, unknown>>;
  if (typeof name !== "string" || !isCopiedDraft(name) || !isCount(count)) return null;
  return value === null || typeof value === "string" ? { name, value, count } : null;
}
/** What one step of the page changed, as it says it; null for anything else. */
export function draftChangesOf(raw: unknown): DraftChange[] | null {
  if (!Array.isArray(raw)) return null;
  const changes = raw.map(draftChangeOf);
  return changes.every((each) => each !== null) ? changes : null;
}
/** All of them at once, as a page says them as it starts; null for anything else. */
export function draftCopyOf(raw: unknown): DraftCopy | null {
  const { drafts, count } = (raw ?? {}) as Partial<Record<keyof DraftCopy, unknown>>;
  if (!Array.isArray(drafts) || !isCount(count)) return null;
  const all = drafts.map((each: unknown) => (Array.isArray(each) ? each : []));
  const fits = ([name, value]: unknown[]) =>
    typeof name === "string" && isCopiedDraft(name) && typeof value === "string";
  return all.every(fits) ? { drafts: all as [string, string][], count } : null;
}

/** What the file says; null for one that isn't whole. */
function parsed(text: string): DraftCopy | null {
  const end = text.indexOf("\n");
  try {
    const { sha256 } = JSON.parse(text.slice(0, end)) as { sha256?: unknown };
    const body = text.slice(end + 1);
    return sha256 === digestOf(body) ? draftCopyOf(JSON.parse(body)) : null;
  } catch {
    return null;
  }
}

export type UnsentWords = ReturnType<typeof unsentWords>;

/**
 * The copy in the folder `dir`. `told` hears its state as that changes.
 * Every write is made in one step of the main process, so the last one before the app ends is the
 * latest: the file is only words, written once a second at most but for what was sent or deleted.
 */
export function unsentWords(dir: string, told: (state: DraftCopyState) => void) {
  const path = join(dir, NAME);
  const drafts = new Map<string, string>();
  /** The count of each one's last change since the start: one told late never undoes a later one. */
  const changedAt = new Map<string, number>();
  let count = -1;
  let chars = 0;
  let dirty = false;
  let state: DraftCopyState = { full: false, stale: false };
  /** The file there holds something that was sent, emptied or deleted since. */
  let isStale = false;
  /** The file there wasn't read: it is put by before another takes its place. */
  let unread = false;
  /** It is held by another program, such as a virus scanner, and may be read in a moment. */
  let isHeld = false;
  let again: ReturnType<typeof setTimeout> | undefined;

  const set = (name: string, value: string | null) => {
    chars -= drafts.has(name) ? name.length + drafts.get(name)!.length : 0;
    drafts.delete(name);
    if (value === null) return;
    drafts.set(name, value);
    chars += name.length + value.length;
  };
  const putBy = () => {
    try {
      renameSync(path, join(dir, `${ASIDE}${Date.now()}`));
    } catch (error) {
      // Still held by another program: nothing is written over it.
      if (codeOf(error) !== "ENOENT") throw error;
    }
    unread = false;
  };
  const read = () => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      unread = isHeld = codeOf(error) !== "ENOENT";
      return;
    }
    isHeld = false;
    const copy = parsed(text);
    unread = copy === null;
    if (copy === null) return;
    for (const [name, value] of copy.drafts) set(name, value);
    ({ count } = copy);
  };
  const say = (next: DraftCopyState) => {
    if (next.full === state.full && next.stale === state.stale) return;
    state = next;
    told(next);
  };
  const now = (): DraftCopy => ({ drafts: [...drafts], count });
  const write = () => {
    clearTimeout(again);
    if (!dirty) return;
    const next = `${path}.next`;
    try {
      if (chars > MAX_CHARS) throw new Error("More than a page keeps");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (unread) putBy();
      const body = JSON.stringify(now());
      rmSync(next, { force: true });
      const file = openSync(next, "wx", 0o600);
      try {
        writeFileSync(file, `${JSON.stringify({ sha256: digestOf(body) })}\n${body}`);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(next, path);
      dirty = isStale = false;
      say({ full: false, stale: false });
    } catch (error) {
      // The file from before is whole still, and stays while it only lacks what was typed since.
      // One that would bring back what was sent or deleted goes, which a full disk allows.
      if (isStale)
        try {
          rmSync(path, { force: true });
          isStale = unread = false;
        } catch {
          // The page's storage says that it is out of date.
        }
      try {
        rmSync(next, { force: true });
      } catch {
        // It goes before the next write.
      }
      say({ full: ["ENOSPC", "EDQUOT"].includes(codeOf(error)), stale: isStale });
      again = setTimeout(write, AGAIN_MS);
    }
  };
  const later = typedOnDisk(write);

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
    /** What a page that starts may take; null when nothing was ever kept, or it can't be read. */
    async copy(): Promise<DraftCopy | null> {
      for (let left = LOOKS; isHeld && count < 0 && left > 0; left -= 1) {
        await new Promise((done) => setTimeout(done, LOOK_MS));
        if (count < 0) read();
      }
      return count < 0 ? null : now();
    },
    /** The page has all of these now, and no others. */
    replace(all: DraftCopy): void {
      const same = (name: string, value: string) => drafts.get(name) === value;
      if (
        all.count === count &&
        all.drafts.length === drafts.size &&
        all.drafts.every(([name, value]) => same(name, value))
      )
        return;
      const names = new Set(all.drafts.map(([name]) => name));
      if ([...drafts.keys()].some((name) => !names.has(name))) isStale = true;
      for (const name of [...drafts.keys()]) set(name, null);
      for (const [name, value] of all.drafts) set(name, value);
      ({ count } = all);
      dirty = true;
      later.now();
    },
    /** The page changed these. What it sent, emptied or deleted, or is sending, is written at once. */
    change(changes: readonly DraftChange[], atOnce: boolean): void {
      for (const { name, value, count: at } of changes) {
        if (at < (changedAt.get(name) ?? 0)) continue;
        changedAt.set(name, at);
        if (value === null && drafts.has(name)) isStale = true;
        set(name, value);
      }
      count = Math.max(count, ...changes.map((each) => each.count));
      dirty = true;
      if (atOnce || changes.some(({ value }) => value === null)) later.now();
      else later.written();
    },
    /** The app is about to end. */
    now: () => later.now(),
    state: () => state,
  };
}
