// The way from a memory back to the chat a bot saved it in (#6696). It goes by the chat's id and the
// run's, as the engine recorded them, never by a title, and changes nothing. The chat's messages
// are read first, so the one shown stays until the place is found, and nothing opens over a newer
// choice. The shell registers how it opens a chat, as `bots/settings-request.ts` does for settings.

import type { ClawtrateBridge, ClawtrateState, Transcript } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { findHistory } from "../find-history.ts";
import { withoutSaidErrors } from "../live.ts";

export type SourceChat = { botId: string; key: string; messageId: string | null; said: string };
export type ChatOpener = {
  /** The person asked for a chat: what it answers says whether that is still their newest choice. */
  begin: () => () => boolean;
  /** Shows the chat, at the message, or at its latest without one. */
  open: (chat: SourceChat) => void;
  /** Done with a chat that was read and not opened. */
  done: (key: string) => void;
};

let opener: ChatOpener | null = null;
const listeners = new Set<() => void>();
const told = () => {
  for (const listener of listeners) listener();
};

/** Returns the way to forget it. */
export function setChatOpener(next: ChatOpener): () => void {
  opener = next;
  told();
  return () => {
    if (opener !== next) return;
    opener = null;
    told();
  };
}

/** How the shell opens a chat; null where nothing can. */
export const useChatOpener = (): ChatOpener | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => opener,
    () => null,
  );

/**
 * Where run `turnId` is in what the chat draws: the person's message it began from, or else the first
 * of its own. Null when neither is there.
 */
export function placeOf(transcript: Transcript, turnId: string): string | null {
  const { items } = withoutSaidErrors(transcript);
  const anchor = transcript.runs.find((run) => run.id === turnId)?.anchorItemId ?? null;
  const item =
    items.find((each) => anchor !== null && each.id === anchor) ??
    items.find((each) => each.runId === turnId);
  return item === undefined ? null : (item.messageId ?? item.id);
}

/** How long a page that was read may take to reach the state. */
const PAGE_MS = 1500;
const LOST = "The connection was lost.";

/** What `pick` finds in the state, as soon as it does: refused once offline, stopped or too late. */
function until<T>(
  bridge: ClawtrateBridge,
  signal: AbortSignal,
  pick: (state: ClawtrateState) => T | undefined,
  late?: { ms: number; why: string },
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let leave = () => {};
    const end = (settle: () => void) => {
      clearTimeout(timer);
      leave();
      signal.removeEventListener("abort", stopped);
      settle();
    };
    const stopped = () => end(() => reject(new Error("Stopped.")));
    const check = () => {
      const state = bridge.getState();
      if (state.connection.status !== "connected") return end(() => reject(new Error(LOST)));
      const found = pick(state);
      if (found !== undefined) end(() => resolve(found));
    };
    if (signal.aborted) return stopped();
    signal.addEventListener("abort", stopped);
    leave = bridge.subscribe(check);
    if (late) timer = setTimeout(() => end(() => reject(new Error(late.why))), late.ms);
    check();
  });
}

/**
 * Reads the chat `key`, a page back at a time, until it holds the run `turnId`: its place, or null
 * when the chat holds it no more. `held` is told once the chat is held for this alone.
 */
export async function findSource(
  bridge: ClawtrateBridge,
  key: string,
  turnId: string | null,
  signal: AbortSignal,
  held: () => void,
): Promise<string | null> {
  if (turnId === null) return null;
  if (bridge.getState().transcripts[key] === undefined) {
    held();
    await bridge.send({ type: "openSession", key, preview: true });
  }
  for (;;) {
    const page = await until(bridge, signal, ({ transcripts }) => {
      const at = transcripts[key];
      return at === undefined || at.status === "loading" || at.behind ? undefined : at;
    });
    if (page.status === "error") throw new Error(page.error ?? "It couldn't be read.");
    const place = placeOf(page, turnId);
    if (place !== null) return place;
    if (findHistory(key, page, true) !== "searching") return null;
    const first = page.items[0]?.id;
    await bridge.send({ type: "loadEarlier", key });
    await until(
      bridge,
      signal,
      ({ transcripts }) => {
        const now = transcripts[key];
        return now?.items[0]?.id !== first || now?.hasMore === false || undefined;
      },
      { ms: PAGE_MS, why: "Couldn't load earlier messages." },
    );
  }
}
