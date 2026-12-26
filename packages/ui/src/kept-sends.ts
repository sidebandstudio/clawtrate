// A person's message on its way (#5864): its words are out of the box, and until its engine has
// answered they are kept in the browser's storage, beside the drafts and as long as they are. When
// the app ends meanwhile, the next start finds them here, asks the engine what became of them, and
// puts those it doesn't have back in their box. Nothing kept here is ever sent by itself.
import {
  attachmentInfoOf,
  type AttachmentInfo,
  type BridgeCommand,
  type BridgeResultFor,
  type MenuRow,
} from "@clawtrate/core";
import type { HandTo } from "./hand-to.ts";
import { onDropped, storage } from "./kept-drafts.ts";
import type { HeldQuote } from "./quotes.ts";

/** What became of one, as the host says it. */
export type Became = BridgeResultFor<Extract<BridgeCommand, { type: "findSent" }>>;
/** A file of it: with `info` the engine keeps it, else nothing is left of it to send (`missing`). */
export type KeptSendFile = {
  name: string;
  mimeType: string;
  bytes: number;
  info: AttachmentInfo | null;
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
  /** The box was emptied of it. Until then the box holds it still. */
  emptied?: true;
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
onDropped((which) => {
  for (const each of here.values()) if (which(each.key)) each.dropped = true;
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
// Another window's change: all of the storage, or one of these.
globalThis.addEventListener?.("storage", ({ key }) => {
  if (key === null || isKeptSend(key)) changed();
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
  let kept = put(name, send);
  let ended = false;
  const end = () => {
    ended = true;
    here.delete(send.id);
    again.delete(send.id);
    free();
  };
  return {
    /** Whether the storage has it: the app's own end then needn't give its words back here. */
    kept: () => kept,
    /** Whether its chat was deleted meanwhile: nothing of it is written any more. */
    dropped: () => mine.dropped === true,
    /** Its words are out of the draft: a storage with no room for them twice has it for them once. */
    emptied() {
      const now = { ...send, emptied: true as const };
      if (put(name, now)) kept = true;
      else {
        remove(name);
        kept = put(name, now) || put(name, send);
      }
    },
    /** Its engine answered, or its words are back in the box. */
    settled() {
      if (ended) return;
      remove(name);
      end();
    },
    /** It is back and stays kept, as the box isn't free. False when the storage has none of it. */
    waits(said: Why, files: KeptSendFile[]) {
      if (ended || !kept || !put(name, { ...send, emptied: true, files, said })) return false;
      end();
      return true;
    },
    /** Its answer can't come any more: it stays kept, to be asked for. False with none kept. */
    leaves() {
      if (ended || !kept) return false;
      left.add(send.id);
      end();
      return true;
    },
  };
}

function put(name: string, send: KeptSend): boolean {
  try {
    storage().setItem(name, JSON.stringify(send));
    changed();
    return true;
  } catch {
    return false;
  }
}

function remove(name: string): void {
  try {
    storage().removeItem(name);
    changed();
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
}

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];

/** One as this app wrote it; null for anything else. */
function read(name: string): KeptSend | null {
  try {
    const kept = JSON.parse(storage().getItem(name) ?? "null") as KeptSend | null;
    if (typeof kept?.id !== "string" || typeof kept.text !== "string") return null;
    return {
      ...kept,
      tasks: texts(kept.tasks),
      files: kept.files.map((file) => ({
        ...file,
        info: file.info && attachmentInfoOf(file.info),
      })),
    };
  } catch {
    return null;
  }
}

/** What the browser keeps for the drafts `keys`, in the order they were pressed. */
function keptFor(keys: readonly string[]): { name: string; send: KeptSend }[] {
  try {
    const store = storage();
    return Array.from({ length: store.length }, (_, at) => store.key(at) ?? "")
      .filter((name) => keys.some((key) => name.startsWith(`${START}${key}|`)))
      .flatMap((name) => {
        const send = read(name);
        return send === null ? [] : [{ name, send }];
      })
      .sort((a, b) => a.send.at - b.send.at);
  } catch {
    return [];
  }
}

/** Whether the browser keeps the message of the id `id`, whichever draft it was. */
export function keepsSend(id: string): boolean {
  try {
    const store = storage();
    for (let at = 0; at < store.length; at += 1) {
      const name = store.key(at) ?? "";
      if (isKeptSend(name) && name.endsWith(`|${id}`)) return true;
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return false;
}

/** One that is back and waits for its box to be free, and the name it is kept under. */
export type WaitingSend = { name: string; send: KeptSend & { said: Why } };
/** Those of the drafts `keys`, in the order they were pressed. */
export const waitingSends = (keys: readonly string[]): WaitingSend[] =>
  keptFor(keys).flatMap(({ name, send }) =>
    send.said ? [{ name, send: { ...send, said: send.said } }] : [],
  );
/**
 * Does `work` with one that waits, unless its box, another window or a press before has it. `forget`
 * ends its keeping, and is false when it was gone already, as with its chat.
 */
export async function withWaiting(
  name: string,
  { id }: KeptSend,
  work: (send: KeptSend, forget: () => boolean) => void | Promise<void>,
): Promise<void> {
  if (here.has(id)) return;
  await alone(id, async () => {
    const send = read(name);
    const forget = () => {
      const there = read(name) !== null;
      remove(name);
      return there;
    };
    if (send?.said) await work(send, forget);
    // Gone in another window: it isn't drawn here any more.
    else changed();
  });
  again.delete(id);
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

/**
 * What a page that ended left on its way for the drafts `keys`, and what waits there for a free box.
 * `ask` says what became of a message, each by itself, as one may still be on its way; one it can't
 * say of yet is left for the next time. Each goes to `settle` with that: null once it is over, else
 * why it is back while it waits on. Then `stored` is told that it is kept no more.
 */
export async function recoverSends(
  keys: readonly string[],
  ask: (send: KeptSend) => Promise<Became>,
  settle: (send: KeptSend, became: Became) => Why | null,
  stored: () => void,
): Promise<void> {
  // Not before the shell has opened the chat, as it does once the box is first drawn.
  await null;
  const over = async (name: string, send: KeptSend) => {
    const became: Became = send.said || send.newTask ? { found: "unsure" } : await ask(send);
    // Gone meanwhile: with its chat, or given back in another window.
    if (read(name) === null) return;
    const said = settle(send, became);
    if (said === null) {
      // Only now: the draft it is in is on the disk first. A full store has room for both after it.
      remove(name);
      stored();
    } else if (!send.said) put(name, { ...send, emptied: true, said });
  };
  const recover = async (name: string, send: KeptSend): Promise<void> => {
    if (here.has(send.id)) return void again.add(send.id);
    // Where windows can't see each other's locks, another may be sending one pressed since.
    if (!locks() && !send.said && send.at >= started && !left.has(send.id)) return;
    // Not connected: asked again on the next connection.
    await alone(send.id, () => over(name, send)).catch(() => {});
    // That connection came before this answer, or its box was free meanwhile.
    const now = again.delete(send.id) ? read(name) : null;
    if (now !== null) await recover(name, now);
  };
  await Promise.all(keptFor(keys).map(({ name, send }) => recover(name, send)));
}
