// Opening a task reads it on the gateway too (F-022), as on the desktop (packages/ui/src/Shell.tsx),
// once this phone's connection writes, connected and granted (`gatewayOwnsUnread`): a task opened
// on read access is read there after the approval. Only the task the chat opened, on the gateway
// it was opened on, and only while the app is in the foreground. The opening's read counts once
// the gateway has it; later, a new reply while the chat is open is read again, one another device
// marked unread stays so, and a refresh that changes neither sends nothing.

import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ConnectionState,
  type Task,
} from "@clawtrate/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { gatewayOwnsUnread } from "./presentation/access.ts";

const onAppState = (changed: () => void) => {
  const subscription = AppState.addEventListener("change", changed);
  return () => subscription.remove();
};
const inForeground = () => AppState.currentState === "active";

export function useGatewayRead(
  connection: ConnectionState,
  task: Task,
  ready: boolean,
  send: (command: BridgeCommand) => Promise<unknown>,
): void {
  const foreground = useSyncExternalStore(onAppState, inForeground);
  // Where the chat was opened: tasks are listed only once the gateway has named itself.
  const [openedOn] = useState(() => gatewayStamp(connection));
  const may =
    ready &&
    foreground &&
    gatewayOwnsUnread(connection) &&
    sameStamp(openedOn, gatewayStamp(connection));
  const opened = useRef(false);
  const unread = task.unread === true;
  const marker = task.unreadMarker ?? null;
  useEffect(() => {
    if (!may || (opened.current && !(unread && marker === null))) return;
    void send({ type: "markTask", key: task.key, unread: false, opened: true }).then(
      () => void (opened.current = true),
      () => {},
    );
  }, [may, unread, marker, task.key, send]);
}
