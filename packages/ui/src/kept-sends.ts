// A person's message on its way (#5864): its words are out of the box, and until its engine has
// answered they are kept in the browser's storage, beside the drafts and as long as they are. When
// the app ends meanwhile, the next start finds them here, asks the engine what became of them, and
// puts those it doesn't have back in their box. Nothing kept here is ever sent by itself.
import {
  attachmentInfoOf,
  TICK_MS,
  UNSURE_MS,
  type AttachmentInfo,
  type BridgeCommand,
  type BridgeResultFor,
  type MenuRow,
  type OutgoingMessage,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { draftHome } from "./draft-home.ts";
import { keptReason } from "./draft-why.ts";
import type { HandTo } from "./hand-to.ts";
import { onDropped, storage } from "./kept-drafts.ts";
import { PRIVATE_FILE, unnamed } from "./private-files.ts";
import type { HeldQuote } from "./quotes.ts";
import { holdFiles, holdSend, takeFileMarks } from "./unsent-here.ts";

/** What became of one, as the host says it. */
export type Became = BridgeResultFor<Extract<BridgeCommand, { type: "findSent" }>>;
/** A file of it: `info` or `held` say who has it, else nothing is left of it to send (`missing`). */
export type KeptSendFile = {
  name: string;
  mimeType: string;
  bytes: number;
  info: AttachmentInfo | null;
  /** The reading view's file and optional page, including while a refusal waits beside the box. */
  reading?: { key: string; page: number | null };
  /** The app holds it under this id, on this device, while the engine doesn't have it. */
  held?: AttachmentInfo;
  /** Added while a secret was asked for: `held` in memory alone, and kept without its name. */
  besideSecret?: true;
  /** `held` in memory alone, and why (`Attached.unkept`). */
  unkept?: "full" | "other";
  /** Why, where its engine said so; else its bytes were in the app that ended. */
  missing?: "gone" | "sent";
};
type Why = { title: string; reason: string | null };
export type KeptSend = {
  /** The id its command goes under. */
  id: string;
  /** When it was pressed. */
  at: number;
  /** Its words make a new chat, which isn't known here: nothing can be asked of it. */
  newTask?: true;
  /**
   * Not a message on its way, but one that Edit takes out of its chat (#5884), by its id there:
   * `id` is the one it goes out under. It is "sent" while it stays in the chat.
   */
  edit?: string;
  /** Stop and settle separates each returned message from the next with a blank line. */
  paragraph?: true;
  app?: string;
  /**
   * Taken out by a Stop and settle that isn't over, from an engine that doesn't say when it was
   * written: how many waited then, up to it. Of what waits still, the first `left - 1` are earlier.
   */
  left?: number;
  /** The box was emptied of it. Until then the box holds it still. */
  emptied?: true;
  /** Length of the draft about to receive these words, while both copies can be on disk. */
  back?: number;
  /**
   * A new bot's first request (#6638): when its engine made that bot. Its id may be another bot's
   * by the next start, which is never given these words (`endSends`).
   */
  made?: number;
  /**
   * A new bot's first request (#6638). While nobody can say whether it arrived it stands in its chat,
   * apart from the box, and is asked about until its engine can (`unsure`). `repeats`: that engine
   * goes by its id, so the same one sent again is there once.
   */
  request?: true;
  unsure?: true;
  repeats?: true;
  /** A send whose answer was lost. Keep it apart from later drafts until its engine settles it. */
  checking?: true;
  /** The question it was to wait behind, and not to answer. */
  queueFor?: string;
  /** Why it is back, while it waits for the box to be free (`boxTaken`). */
  said?: Why;
  text: string;
  handTo: HandTo | null;
  chips: Pick<MenuRow, "kind" | "name" | "insert">[];
  /** The keys of the tasks it links. */
  tasks: string[];
  files: KeptSendFile[];
  quotes: readonly HeldQuote[];
};

// Named as a draft's parts are, so it goes with its chat, its bot or its computer (`dropDrafts`).
const START = "clawtrate.draft-sending.";
export const isKeptSend = (name: string): boolean => name.startsWith(START);
/** Those this window sends or asks about now, each with its draft, and whether that was dropped. */
const here = new Map<string, { key: string; dropped?: true }>();
/**
 * This window's own with a file added beside a secret, whole, by the name each is kept under: what
 * the storage has of it says neither that file's name nor a reason that may (#6804).
 */
const whole = new Map<string, { send: KeptSend; stored: string }>();
const withoutNames = (send: KeptSend): KeptSend => ({
  ...send,
  ...(send.said && { said: { ...send.said, reason: keptReason(send.said.reason) } }),
  files: send.files.map((file) =>
    file.besideSecret
      ? {
          ...file,
          name: PRIVATE_FILE,
          info: file.info && unnamed(file.info),
          ...(file.held && { held: unnamed(file.held) }),
        }
      : file,
  ),
});

// The browser can keep a message while its files still live only in this window.
// Give each upload its own count so the next draft never clears it.
const uploading = new Map<string, string[]>();
function holdUpload(name: string, ids: string[] = []) {
  if (ids.length) uploading.set(name, ids);
  else if (!uploading.delete(name)) return;
  holdFiles(name.slice(START.length), ids.length, ids);
}

/** A disk write started in the box can finish after Send took the file. */
export function savedUpload(id: string) {
  for (const [name, ids] of uploading) {
    if (!ids.includes(id) || !read(name)?.files.some((file) => file.held?.id === id)) continue;
    holdUpload(
      name,
      ids.filter((each) => each !== id),
    );
  }
}

onDropped((which, dropped) => {
  for (const name of uploading.keys()) if (which(name.slice(START.length))) holdUpload(name);
  for (const name of dropped.keys()) whole.delete(name);
  for (const [id, each] of here) {
    if (!which(each.key)) continue;
    each.dropped = true;
    holdSend(id, null);
  }
  changed();
});
/** How often what is kept changed in this window, for a screen that draws what waits. */
let version = 0;
const readers = new Set<() => void>();
export const keptSendsVersion = () => version;
export function onKeptSends(read: () => void): () => void {
  readers.add(read);
  return () => void readers.delete(read);
}
function changed() {
  version += 1;
  for (const read of [...readers]) read();
}
/** How often one of this window's came back to wait: its box may be free by then. */
let backs = 0;
export const sendsBack = () => backs;
/** Has the open box look again at what is kept for it. */
export const lookAgain = () => {
  backs += 1;
  changed();
};
// Another window's change: all of the storage, or one of these.
globalThis.addEventListener?.("storage", ({ key, newValue }) => {
  if (key !== null && !isKeptSend(key)) return;
  // One that couldn't be deleted is over as well (`remove`).
  if (newValue === null || newValue === "null") {
    for (const name of uploading.keys()) if (key === null || name === key) holdUpload(name);
    removed();
  } else changed();
});
/** Those to ask about once more, as they were asked for while this window did already. */
const again = new Set<string>();
/** What this window finds there from before it wasn't sent by it. */
const started = Date.now();
/** Those it sent since and has let go of (`leaves`). */
const left = new Set<string>();
const lockOf = (id: string) => `clawtrate.sending.${id}`;
/** What every window of the app sees, and what ends with the window that holds it. */
const locks = (): LockManager | undefined => globalThis.navigator?.locks;

/** How long nothing is said of a message on its way. */
const SLOW_MS = 5_000;
/** Those on their way for that long that this device has no room to keep. */
const noRoom = new Set<string>();
/** Whether the row of a message on its way says so. */
export function useNoRoom({ id, onItsWay }: OutgoingMessage): boolean {
  const has = () => onItsWay === true && noRoom.has(id);
  return useSyncExternalStore(onKeptSends, has, has);
}
export const NO_ROOM =
  "Clawtrate has no room left to keep a copy of this message. If it closes before the message goes out, it's gone. Send or delete some unsent messages to make room.";
/** Keeps `send` for the draft `key` until it is `settled`. */
export function keepSend(key: string, send: KeptSend) {
  const name = `${START}${key}|${send.id}`;
  const mine: { key: string; dropped?: true } = { key };
  let free = () => {};
  const over = new Promise<void>((resolve) => (free = resolve));
  here.set(send.id, mine);
  locks()
    ?.request(lockOf(send.id), () => over)
    .catch(() => {});
  let now = send;
  // Asked for again under its id, the copy from before is as good.
  let kept = put(name, now) || read(name) !== null;
  let ended = false;
  const due = Date.now() + SLOW_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** With no room for it, it is written once there is some; till then its row says so (`useNoRoom`). */
  const seekRoom = () => {
    clearTimeout(retry);
    // One that Edit takes out is still in its chat, or in its box by then.
    holdSend(send.id, kept || send.edit !== undefined ? null : key);
    if (kept) {
      if (noRoom.delete(send.id)) changed();
      return;
    }
    const pause = Math.max(due - Date.now(), noRoom.has(send.id) ? SLOW_MS : 0);
    retry = setTimeout(() => {
      if (mine.dropped) return;
      kept = put(name, now);
      if (!kept && !noRoom.has(send.id)) {
        noRoom.add(send.id);
        changed();
      }
      seekRoom();
    }, pause);
  };
  seekRoom();
  const end = () => {
    ended = true;
    clearTimeout(retry);
    if (noRoom.delete(send.id)) changed();
    holdSend(send.id, null);
    here.delete(send.id);
    again.delete(send.id);
    free();
  };
  return {
    /** Whether the storage has it: the app's own end then needn't give its words back here. */
    kept: () => kept,
    /** Whether another has given it back meanwhile, or its chat was deleted. */
    gone: () => kept && read(name) === null,
    /** Whether its chat was deleted meanwhile: nothing of it is written any more. */
    dropped: () => mine.dropped === true,
    /** Before its chips leave the box, including those still awaiting their first disk reply. */
    taking(files: readonly { key: string; info: AttachmentInfo | null }[]) {
      if (ended || mine.dropped) return;
      const ids = takeFileMarks(key, name.slice(START.length), files);
      if (ids.length) uploading.set(name, ids);
    },
    /** Its words are out of the draft: a storage with no room for them twice has it for them once. */
    emptied() {
      if (ended || mine.dropped) return;
      now = { ...send, emptied: true };
      if (put(name, now)) kept = true;
      else {
        remove(name, true);
        kept = put(name, now) || put(name, send);
      }
      seekRoom();
    },
    returning(words: string, why: Why) {
      if (kept && !ended && !mine.dropped) markReturn(name, now, words, why);
    },
    /** Its engine answered, or its words are back in the box. */
    settled() {
      if (ended) return;
      remove(name);
      end();
    },
    /** It is back and stays kept, as the box isn't free. False when the storage has none of it. */
    waits(said: Why, files: KeptSendFile[]) {
      if (ended || mine.dropped || !kept) return false;
      if (!put(name, { ...send, emptied: true, files, said })) return false;
      const ids = uploading.get(name);
      if (ids)
        holdUpload(
          name,
          ids.filter((id) => files.some((file) => file.held?.id === id)),
        );
      end();
      lookAgain();
      return true;
    },
    /**
     * Its answer can't come any more: it stays kept, to be asked for. `unsure`: and its chat says so
     * meanwhile. False with none kept.
     */
    leaves(unsure = false, files = now.files) {
      if (ended || mine.dropped || !kept) return false;
      if (unsure) {
        const waiting: KeptSend = now.request
          ? { ...now, unsure: true }
          : { ...now, files, emptied: true, checking: true };
        if (!put(name, waiting)) return false;
      }
      left.add(send.id);
      end();
      if (unsure) {
        backs += 1;
        changed();
      }
      return true;
    },
  };
}

/** Before writing the draft, mark this send alone. A separately typed copy can have the
 * very same words. Don't keep a second copy of the rest of the draft to tell them apart. */
function markReturn(name: string, send: KeptSend, words: string, why: Why): void {
  if (!send.text || send.edit !== undefined || send.request) return;
  const back = words.length;
  if (put(name, { ...send, back, said: why })) return;
  // At the quota, use the space of the emptied flag. The host can still say why it came back.
  const { emptied: _, ...rest } = send;
  put(name, { ...rest, back });
}

export function alreadyBack(send: KeptSend, words: string): boolean {
  return send.back === words.length && words.includes(send.text);
}

function put(name: string, send: KeptSend): boolean {
  stale.delete(name);
  try {
    const isPrivate = send.files.some(({ besideSecret }) => besideSecret);
    const stored = JSON.stringify(isPrivate ? withoutNames(send) : send);
    storage().setItem(name, stored);
    if (isPrivate) whole.set(name, { send, stored });
    changed();
    return true;
  } catch {
    return false;
  }
}

/**
 * Those that are over while the storage doesn't let go of them, each with what is there: a start would
 * give it back once more (#8642). None counts here any more, and each is tried again. With anything
 * else there by now, another window keeps a message under that name.
 */
const stale = new Map<string, string | null | undefined>();
/** One that can't be read for a while still is. */
const isStale = (name: string) =>
  stale.has(name) && [stale.get(name), undefined].includes(valueOf(name));
export const endStale = (): void => {
  for (const name of [...stale.keys()])
    if (isStale(name)) remove(name);
    else stale.delete(name);
};
function valueOf(name: string): string | null | undefined {
  try {
    return storage().getItem(name);
  } catch {
    return undefined;
  }
}

function remove(name: string, retrying = false): void {
  if (!retrying) {
    holdUpload(name);
    if (!isStale(name)) stale.set(name, valueOf(name));
  }
  whole.delete(name);
  try {
    storage().removeItem(name);
    stale.delete(name);
  } catch {
    if (retrying) return;
    try {
      // No message, and shorter than any: a full storage takes it, and the next start finds none.
      storage().setItem(name, "null");
      stale.set(name, "null");
    } catch {
      return;
    }
  }
  removed();
}

/**
 * The person takes `file` off the draft `key`: a copy of a message that is back there must not put it
 * on again (#8642), also one from before the draft moved there. False where one that the storage
 * doesn't let change would.
 */
export function leavesSends(key: string, { id, fileName }: AttachmentInfo): boolean {
  endStale();
  const isIt = ({ info, held }: KeptSendFile) => (info ?? held)?.id === id;
  // The engine names a file it gives back by an id of its own, so its name counts too in a copy whose
  // draft is this one by now.
  let leaves = ![...stale.keys()].some((name) => {
    const send = read(name);
    const isHere = send !== null && draftHome(keyIn(name, send)) === draftHome(key);
    return send?.files.some((file) => isIt(file) || (isHere && file.name === fileName));
  });
  for (const { name, send } of keptWhere(() => true))
    if (send.files.some(isIt))
      leaves = put(name, { ...send, files: send.files.filter((file) => !isIt(file)) }) && leaves;
  return leaves;
}
/** One is kept no more: another that Edit took out may have waited for it to go first (`isBehind`). */
function removed(): void {
  const waits = ({ edit, said, id }: KeptSend) =>
    edit !== undefined && (said !== undefined || unwritten.has(id));
  if (keptWhere(() => true).some(({ send }) => waits(send))) lookAgain();
  else changed();
}

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];

/** One as this app wrote it; null for anything else. */
function read(name: string): KeptSend | null {
  try {
    const stored = storage().getItem(name) ?? "null";
    const mine = whole.get(name);
    const kept = mine?.stored === stored ? mine.send : (JSON.parse(stored) as KeptSend | null);
    if (typeof kept?.id !== "string" || typeof kept.text !== "string") return null;
    return {
      ...kept,
      ...(kept.back !== undefined && { emptied: true as const }),
      tasks: texts(kept.tasks),
      files: kept.files.map((file) => ({
        ...file,
        info: file.info && attachmentInfoOf(file.info),
        ...(file.held && { held: attachmentInfoOf(file.held) }),
      })),
    };
  } catch {
    return null;
  }
}

/** What the browser keeps for the drafts `keys`, in the order they were pressed. */
const keptFor = (keys: readonly string[]) =>
  keptWhere((name) => keys.some((key) => name.startsWith(`${START}${key}|`)));
function keptWhere(is: (name: string) => boolean): { name: string; send: KeptSend }[] {
  try {
    const store = storage();
    return Array.from({ length: store.length }, (_, at) => store.key(at) ?? "")
      .filter((name) => isKeptSend(name) && !isStale(name) && is(name))
      .flatMap((name) => {
        const send = read(name);
        return send === null ? [] : [{ name, send }];
      })
      .sort((a, b) => a.send.at - b.send.at);
  } catch {
    return [];
  }
}

/** The copies kept for the draft `key` of what Edit takes out. `unsure`: it isn't known yet if it did. */
export const editsKept = (key: string) =>
  keptFor([key]).flatMap(({ send: { id, edit, at, left, said } }) =>
    edit === undefined ? [] : [{ id, edit, at, left, unsure: !said }],
  );
/** A Stop and settle has taken out all that waited in the chat of the draft `key` (`left`). */
export function settleOver(key: string): void {
  for (const { name, send } of keptFor([key])) {
    if (send.left === undefined) continue;
    const { left: _, ...rest } = send;
    put(name, rest);
  }
}
/**
 * Whether one that Edit took out has to wait for a later one still kept for the drafts `keys`. The
 * latest goes into the box first and each before it in front, so a restart between them, which
 * forgets what stands in the box, leaves them in order.
 */
const isBehind = (keys: readonly string[], { edit, at }: KeptSend): boolean =>
  edit !== undefined && keptFor(keys).some(({ send }) => send.edit !== undefined && send.at > at);

/** Keeps one an earlier start left, for its chat to ask about: no window sends it. */
export function keepLeft(key: string, send: KeptSend): boolean {
  if (!put(`${START}${key}|${send.id}`, send)) return false;
  left.add(send.id);
  backs += 1;
  changed();
  return true;
}

const keyIn = (name: string, { id }: KeptSend) => name.slice(START.length, -(id.length + 1));
/** The keys that start with `start` of the drafts with a message kept here. */
export const keysWithSends = (start: string): string[] =>
  keptWhere((each) => each.startsWith(START + start)).map(({ name, send }) => keyIn(name, send));

/** Ends those of the drafts whose key starts with `start` that `gone` picks, by that key too. */
export function endSends(start: string, gone: (send: KeptSend, key: string) => boolean): void {
  for (const { name, send } of keptWhere((each) => each.startsWith(START + start)))
    if (gone(send, keyIn(name, send))) remove(name);
}

/** Whether the browser keeps the message of the id `id`, whichever draft it was. */
export const keepsSend = (id: string): boolean =>
  keptWhere((name) => name.endsWith(`|${id}`)).length > 0;

/**
 * Those whose engine is to say what became of them, by id: how long it hasn't, how long of that
 * there was a connection, and what ends the wait for the answer that is out.
 */
const unsaid = new Map<
  string,
  { since: number; connected: number; lasting?: true; giveUp?: () => void }
>();
/** What stands under a first request nobody can say of. */
export const UNKNOWN: Why = { title: "We couldn't confirm this was sent.", reason: null };
const CHECKING: Why = {
  title: "This message isn't confirmed yet.",
  reason: "Clawtrate is checking whether it arrived.",
};
/** Why those are back that the storage had no room to say it of, by id, till it has. */
const unwritten = new Map<string, Why>();
/**
 * One that is back and waits for its box to be free, and the name it is kept under. `asked`: not
 * back yet, as its engine is still to say whether it arrived. `unsure`: that can't be said.
 */
export type WaitingSend = {
  name: string;
  send: KeptSend & { said: Why };
  asked?: true;
  unsure?: true;
};
/** Those of the drafts `keys`, in the order they were pressed. */
export const waitingSends = (keys: readonly string[]): WaitingSend[] =>
  keptFor(keys).flatMap(({ name, send }): WaitingSend[] => {
    const said = send.said ?? unwritten.get(send.id);
    if (said) return [{ name, send: { ...send, said } }];
    if (send.unsure) return [{ name, send: { ...send, said: UNKNOWN }, unsure: true }];
    // One the box still holds is there to read.
    if (!send.checking && (!send.emptied || (unsaid.get(send.id)?.since ?? 0) < SLOW_MS)) return [];
    return [{ name, send: { ...send, said: CHECKING }, asked: true }];
  });
/** What asks the host for one of the chat `key`. */
export const askOf = (key: string, { id, edit }: KeptSend) =>
  ({ type: "findSent", key, sendId: id, ...(edit !== undefined && { edit }) }) as const;
/** Asks for `send`, until its engine has said or was given long enough. */
async function askFor(send: KeptSend, ask: Ask): Promise<Became> {
  const wait = unsaid.get(send.id) ?? {
    ...{ since: 0, connected: 0 },
    // It is never given up on, as nothing else ends it.
    ...(send.request && { lasting: true as const }),
  };
  unsaid.set(send.id, wait);
  const over = new Promise<Became>((resolve) => {
    wait.giveUp = () => resolve({ found: "unsure" });
  });
  try {
    const became: Became =
      wait.lasting || wait.connected < UNSURE_MS
        ? await Promise.race([ask(send), over])
        : { found: "unsure" };
    unsaid.delete(send.id);
    if (wait.since >= SLOW_MS) changed();
    return became;
  } finally {
    delete wait.giveUp;
  }
}
/** Ends one that waits, unless its box or another window has it now. False when it was gone by then. */
export async function endWaiting(name: string, { id }: KeptSend): Promise<boolean> {
  if (here.has(id)) return false;
  let ended = false;
  await alone(id, () => {
    ended = read(name) !== null;
    remove(name);
  });
  again.delete(id);
  if (ended) unwritten.delete(id);
  return ended;
}
/**
 * Sends one again that nobody can say of, as its row's button does, in this window alone: `go`
 * answers whether its engine has it now. If not, it is asked about at once.
 */
export async function sendUnsure(
  name: string,
  { id }: KeptSend,
  go: () => Promise<boolean>,
): Promise<void> {
  if (here.has(id)) return;
  await alone(id, async () => {
    if (read(name) !== null && (await go())) remove(name);
  });
  again.delete(id);
  backs += 1;
  changed();
}
/** Does `work` with the one of the id `id` in no window but this, and only once here. */
async function alone(id: string, work: () => void | Promise<void>): Promise<void> {
  here.set(id, { key: "" });
  try {
    // Held by the window that sends it, or that asks already: that one gives it back.
    const shared = locks();
    if (shared)
      await shared.request(lockOf(id), { ifAvailable: true }, (lock) =>
        lock ? work() : undefined,
      );
    else await work();
  } finally {
    here.delete(id);
  }
}

/** The pauses before what couldn't be said yet is asked for again: the first, and the longest. */
const ASK_AGAIN_MS = 5_000;
const ASK_AGAIN_MAX_MS = 60_000;
type Ask = (send: KeptSend) => Promise<Became>;
export type MarkReturn = (words: string, why: Why) => void;
type Settle = (send: KeptSend, became: Became, behind: boolean, mark: MarkReturn) => Why | null;
/**
 * What a page that ended left on its way for the drafts `keys`, and what waits there for a free box.
 * `ask` says what became of a message, each by itself, as one may still be on its way; one it can't
 * say of yet is asked for again, under the same id, until this is stopped. Each goes to `settle`
 * with that: null once it is over, else why it is back while it waits on, as one that is `behind` a
 * later one does. Then `stored` is told that it is kept no more. One nobody has said of in
 * `UNSURE_MS` with a connection (`connected`) is over too, as one that may have arrived. Gives back
 * what stops the asking again.
 */
export function recoverSends(
  keys: readonly string[],
  connected: boolean,
  ask: Ask,
  settle: Settle,
  stored: () => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  const ids = new Set<string>();
  const look = async (pause: number) => {
    // Not before the shell has opened the chat, as it does once the box is first drawn.
    await null;
    const all = recoverOnce(keys, ids, ask, settle, stored);
    if (ids.size > 0 && !stopped) clock ??= setInterval(tick, TICK_MS);
    if ((await all) || stopped) return clearInterval(clock);
    timer = setTimeout(() => {
      timer = undefined;
      void look(Math.min(pause * 2, ASK_AGAIN_MAX_MS));
    }, pause);
  };
  const tick = () => {
    for (const id of ids) {
      const wait = unsaid.get(id);
      if (!wait) continue;
      wait.since += TICK_MS;
      if (connected) wait.connected += TICK_MS;
      if (wait.since === SLOW_MS) changed();
      if (wait.lasting || wait.connected < UNSURE_MS) continue;
      if (wait.giveUp) wait.giveUp();
      else if (timer !== undefined) {
        // Between two questions: said now, not with the next one.
        clearTimeout(timer);
        timer = undefined;
        void look(ASK_AGAIN_MS);
      }
    }
  };
  void look(ASK_AGAIN_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(clock);
  };
}
/** Asks for each once, and adds it to `ids`. False when one of them couldn't be said yet. */
async function recoverOnce(
  keys: readonly string[],
  ids: Set<string>,
  ask: Ask,
  settle: Settle,
  stored: () => void,
): Promise<boolean> {
  /** False while an unconfirmed send stays apart from the box. */
  const over = async (name: string, kept: KeptSend): Promise<boolean> => {
    // One known already, with no room to say it: its engine isn't asked again.
    const known = kept.said ?? unwritten.get(kept.id);
    const was: KeptSend = known ? { ...kept, emptied: true, said: known } : kept;
    const became: Became = known || was.newTask ? { found: "unsure" } : await askFor(was, ask);
    const now = read(name);
    // Gone meanwhile: with its chat, or given back in another window.
    if (now === null) return true;
    // Without a file that was taken off the box meanwhile.
    const send: KeptSend = { ...was, files: now.files };
    // Taking it back offline can end the send before the engine answers. A timeout
    // or another lost connection still says nothing about delivery.
    // A return mark can outlive its explanation when storage fills. It was
    // written only after the check had already settled.
    if (kept.checking && kept.back === undefined && !known && became.found === "unsure")
      return false;
    if (kept.request && became.found === "unsure") {
      const repeats = became.repeats === true;
      if (!kept.unsure || (repeats && !kept.repeats))
        put(name, {
          ...kept,
          emptied: true,
          unsure: true,
          ...(repeats && { repeats: true as const }),
        });
      return false;
    }
    const said = settle(send, became, isBehind(keys, send), (words, why) =>
      markReturn(name, send, words, why),
    );
    unwritten.delete(send.id);
    if (said === null) {
      // Only now: the draft it is in is on the disk first. A full store has room for both after it.
      remove(name);
      stored();
    } else {
      const { unsure: _unsure, repeats: _repeats, ...back } = send;
      if (!kept.said && !put(name, { ...back, emptied: true, said })) {
        unwritten.set(send.id, said);
        changed();
      }
    }
    return true;
  };
  const recover = async (name: string, send: KeptSend): Promise<boolean> => {
    if (!send.said && !send.newTask) ids.add(send.id);
    if (here.has(send.id)) {
      again.add(send.id);
      return false;
    }
    // Where windows can't see each other's locks, another may be sending one pressed since.
    if (!locks() && !send.said && send.at >= started && !left.has(send.id)) return true;
    let known = false;
    // Not connected, or no answer in time: asked again on the next connection, or after a pause.
    await alone(send.id, async () => {
      known = await over(name, send);
    }).catch(() => {});
    // That connection came before this answer, or its box was free meanwhile.
    const now = again.delete(send.id) && !isStale(name) ? read(name) : null;
    return now === null ? known : recover(name, now);
  };
  const all = await Promise.all(keptFor(keys).map(({ name, send }) => recover(name, send)));
  return all.every(Boolean);
}
