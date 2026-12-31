// The rows of "Sent in chat" for the task open in Files (F-635): the
// conversation the pane holds, and, while its older part isn't loaded, the
// gateway's list of the task's files, read on the connection live now. A list
// read on another connection, another gateway or for another task is never
// used: it is dropped as the tab's other lists are.

import {
  gatewayStamp,
  type ClawtrateBridge,
  type HandedFileList,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { sentList, type SentList } from "./sent-in-chat.ts";

/** Where a list was read: the task, the gateway, and the connection (its hello). */
export type Read = { taskKey: string; gatewayId: string | null; target: number; at: number | null };

/**
 * The list read for `here`, or null: one read for another task, on another gateway or another
 * connection, or before the gateway named itself, is never used.
 */
export function listedHere(
  listed: { read: Read; list: HandedFileList } | null,
  here: Read,
): HandedFileList | null {
  if (!listed) return null;
  const { read } = listed;
  return read.taskKey === here.taskKey &&
    read.gatewayId !== null &&
    read.gatewayId === here.gatewayId &&
    read.target === here.target &&
    read.at === here.at
    ? listed.list
    : null;
}

export function useSentInChat({
  bridge,
  taskKey,
  transcript,
  visible,
  online,
  connectedAt,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  transcript: Transcript | undefined;
  visible: boolean;
  online: boolean;
  connectedAt: number | null;
}): SentList {
  const [listed, setListed] = useState<{ read: Read; list: HandedFileList } | null>(null);
  const older = transcript?.sessionKey === taskKey && transcript.hasMore;
  // Shown, the conversation's older part not loaded, or the connection back: read it.
  useEffect(() => {
    if (!visible || !online || !older) return;
    const stamp = gatewayStamp(bridge.getState().connection);
    const read: Read = { taskKey, ...stamp, at: connectedAt };
    let live = true;
    bridge.invoke({ type: "listHandedFiles", key: taskKey, stamp }).then(
      (list) => {
        if (live) setListed({ read, list });
      },
      // The conversation's own files are still listed.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, taskKey, visible, online, older, connectedAt]);
  const { gatewayId, target } = bridge.getState().connection;
  const current = listedHere(listed, { taskKey, gatewayId, target, at: connectedAt });
  // A word of a reply changes the transcript but not its messages: the list stays the same one.
  const items = transcript?.sessionKey === taskKey ? transcript.items : undefined;
  return useMemo(
    () => sentList(items && { items, hasMore: older === true }, current),
    [items, older, current],
  );
}
