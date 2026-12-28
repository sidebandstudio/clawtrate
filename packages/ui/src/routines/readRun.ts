import type { RunConversation } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import type { Read } from "./read.ts";

/** How the window reads chats, for a run read here as its open chat would be. */
export type Reading = {
  /** Whether the window is on screen: what a hidden one shows is seen by nobody. */
  shown: boolean;
  /** The chats marked as unread in this window, which stay so until they are opened again. */
  kept: ReadonlySet<string>;
  /** Reads a chat, where this window may. */
  read: (key: string, mark: number | null, through: number) => void;
};

/**
 * Reads the chat of a run shown here in full, as opening the chat does: once for each run opened.
 * It waits for the window and the connection, and then reads the run again first, as the chat may
 * hold something newer by then. `mark` is the chat's mark as unread by hand, if any: one made since
 * the run was opened stays. It gives the run as it was read last.
 */
export function useReadRun(
  chat: { key: string; mark: number | null; unread: boolean } | null,
  first: Read<RunConversation>,
  again: () => Promise<RunConversation>,
  connected: boolean,
  reading: Reading,
): Read<RunConversation> {
  const [newer, setNewer] = useState<{ than: Read<RunConversation>; read: typeof first } | null>(
    null,
  );
  const read = newer?.than === first ? newer.read : first;
  const byHand = chat !== null && (chat.mark !== null || reading.kept.has(chat.key));
  const mark = byHand ? `${chat.mark}:${reading.kept.has(chat.key)}` : null;
  const [opened] = useState(mark);
  const now = { chat, again, reading, first, stays: mark !== null && mark !== opened };
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  const done = useRef(false);
  /** Read while nobody could see it. */
  const unseen = useRef<Read<RunConversation> | null>(null);
  const seen = connected && reading.shown;
  useEffect(() => {
    const through =
      read.status === "ready" && read.value.status === "kept" ? read.value.readThrough : undefined;
    // A read lost with the connection is never replayed. Check what is still on screen first.
    if (!connected && chat?.unread) done.current = false;
    if (through === undefined || done.current) return;
    if (!seen) {
      unseen.current = read;
      return;
    }
    if (unseen.current !== read) {
      done.current = true;
      const { chat, reading, stays } = latest.current;
      if (chat !== null && !stays) reading.read(chat.key, chat.mark, through);
      return;
    }
    let live = true;
    const than = latest.current.first;
    latest.current.again().then(
      (value) => live && setNewer({ than, read: { status: "ready", value } }),
      // The run stays as it is shown, and its chat unread.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [read, seen, connected, chat?.unread]);
  return read;
}
