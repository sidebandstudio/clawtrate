// A person's message on its way (#5864): its words are out of the box, and until its engine has
// answered they are kept in the browser's storage, beside the drafts and as long as they are. When
// the app ends meanwhile, the next start finds them here, asks the engine what became of them, and
// puts those it doesn't have back in their box. Nothing kept here is ever sent by itself.
import { attachmentInfoOf, type AttachmentInfo, type MenuRow } from "@clawtrate/core";
import type { HandTo } from "./hand-to.ts";
import { storage } from "./kept-drafts.ts";
import type { HeldQuote } from "./quotes.ts";

/** A file of it: with `info` the engine keeps it, else its bytes were in the app that ended. */
export type KeptSendFile = {
  name: string;
  mimeType: string;
  bytes: number;
  info: AttachmentInfo | null;
};
export type KeptSend = {
  /** The id its command goes under. */
  id: string;
  /** When it was pressed. */
  at: number;
  /** Its words make a new chat, which isn't known here: nothing can be asked of it. */
  newTask?: true;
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
/** Those this window sends or asks about now. */
const here = new Set<string>();
const lockOf = (id: string) => `clawtrate.sending.${id}`;
/** What every window of the app sees, and what ends with the window that holds it. */
const locks = (): LockManager | undefined => globalThis.navigator?.locks;

/** Keeps `send` for the draft `key` until it is `settled`. */
export function keepSend(key: string, send: KeptSend) {
  const name = `${START}${key}|${send.id}`;
  const put = () => {
    try {
      storage().setItem(name, JSON.stringify(send));
      return true;
    } catch {
      return false;
    }
  };
  let free = () => {};
  const over = new Promise<void>((resolve) => (free = resolve));
  here.add(send.id);
  locks()
    ?.request(lockOf(send.id), () => over)
    .catch(() => {});
  let kept = put();
  return {
    /** Whether the storage has it: the app's own end then needn't give its words back here. */
    kept: () => kept,
    /** Its words are out of the draft: a storage with no room for them twice has it for them once. */
    emptied() {
      kept ||= put();
    },
    /** Its engine answered, or its words go back in the box. */
    settled() {
      remove(name);
      here.delete(send.id);
      free();
    },
  };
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
 * What an app that ended left on its way for the drafts `keys`. `ask` says what became of a message;
 * one it can't say of yet is left for the next time. Each that isn't in its chat, or may not be, goes
 * to `giveBack`, the one pressed last first, so each in front of the ones after it. Answers what to
 * tell the person: "unsure" when any of them may have arrived, null when nothing came back.
 */
export async function recoverSends(
  keys: readonly string[],
  ask: (send: KeptSend) => Promise<"sent" | "not-sent" | "unsure">,
  giveBack: (send: KeptSend) => void,
): Promise<"not-sent" | "unsure" | null> {
  let told: "not-sent" | "unsure" | null = null;
  const settle = async (name: string, send: KeptSend) => {
    const became = send.newTask ? "unsure" : await ask(send);
    // Gone meanwhile: with its chat, or given back in another window.
    if (read(name) === null) return;
    // Taken away first: a full store has room for its words once, not twice.
    remove(name);
    if (became === "sent") return;
    giveBack(send);
    if (told !== "unsure") told = became;
  };
  for (const { name, send } of keptFor(keys)) {
    if (here.has(send.id)) continue;
    here.add(send.id);
    try {
      // Held by the window that sends it, or that asks already: that one gives it back.
      const shared = locks();
      if (shared)
        await shared.request(lockOf(send.id), { ifAvailable: true }, (lock) =>
          lock ? settle(name, send) : undefined,
        );
      else await settle(name, send);
    } catch {
      // Not connected any more: asked again on the next connection.
      break;
    } finally {
      here.delete(send.id);
    }
  }
  return told;
}
