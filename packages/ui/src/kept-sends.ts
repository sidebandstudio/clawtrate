// A person's message on its way (#5864): its words are out of the box, and until its engine has
// answered they are kept in the browser's storage, beside the drafts and as long as they are. When
// the app ends meanwhile, the next start finds them here, asks the engine what became of them, and
// puts those it doesn't have back in their box. Nothing kept here is ever sent by itself.
import { attachmentInfoOf, type AttachmentInfo, type MenuRow } from "@clawtrate/core";
import type { HandTo } from "./hand-to.ts";
import { onDropped, storage } from "./kept-drafts.ts";
import type { HeldQuote } from "./quotes.ts";

/** What became of one: in its chat, not there and never to be, or neither can be said. */
export type Became = "sent" | "not-sent" | "unsure";
/** A file of it: with `info` the engine keeps it, else its bytes were in the app that ended. */
export type KeptSendFile = {
  name: string;
  mimeType: string;
  bytes: number;
  info: AttachmentInfo | null;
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
});
/** What this window finds there from before it wasn't sent by it. */
const started = Date.now();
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
  };
}

function put(name: string, send: KeptSend): boolean {
  try {
    storage().setItem(name, JSON.stringify(send));
    return true;
  } catch {
    return false;
  }
}

function remove(name: string): void {
  try {
    storage().removeItem(name);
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

/** What the browser keeps for the drafts `keys`, the one pressed last first. */
function keptFor(keys: readonly string[]): { name: string; send: KeptSend }[] {
  try {
    const store = storage();
    return Array.from({ length: store.length }, (_, at) => store.key(at) ?? "")
      .filter((name) => keys.some((key) => name.startsWith(`${START}${key}|`)))
      .flatMap((name) => {
        const send = read(name);
        return send === null ? [] : [{ name, send }];
      })
      .sort((a, b) => b.send.at - a.send.at);
  } catch {
    return [];
  }
}

/**
 * What an app that ended left on its way for the drafts `keys`, and what waits there for a free box.
 * `ask` says what became of a message; one it can't say of yet is left for the next time. Each goes
 * to `settle` with that, the one pressed last first, so each in front of the ones after it: null once
 * it is over, else why it is back while it waits on. Then `stored` is told that it is kept no more.
 */
export async function recoverSends(
  keys: readonly string[],
  ask: (send: KeptSend) => Promise<Became>,
  settle: (send: KeptSend, became: Became) => Why | null,
  stored: () => void,
): Promise<void> {
  const recover = async (name: string, send: KeptSend) => {
    const became = send.said || send.newTask ? "unsure" : await ask(send);
    // Gone meanwhile: with its chat, or given back in another window.
    if (read(name) === null) return;
    const said = settle(send, became);
    if (said === null) {
      // Only now: the draft it is in is on the disk first. A full store has room for both after it.
      remove(name);
      stored();
    } else if (!send.said) put(name, { ...send, emptied: true, said });
  };
  for (const { name, send } of keptFor(keys)) {
    if (here.has(send.id)) continue;
    // Where windows can't see each other's locks, another may be sending one pressed since.
    if (!locks() && !send.said && send.at >= started) continue;
    here.set(send.id, { key: "" });
    try {
      // Held by the window that sends it, or that asks already: that one gives it back.
      const shared = locks();
      if (shared)
        await shared.request(lockOf(send.id), { ifAvailable: true }, (lock) =>
          lock ? recover(name, send) : undefined,
        );
      else await recover(name, send);
    } catch {
      // Not connected any more: asked again on the next connection.
      break;
    } finally {
      here.delete(send.id);
    }
  }
}
