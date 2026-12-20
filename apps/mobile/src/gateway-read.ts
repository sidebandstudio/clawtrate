// Opening a task reads it on the gateway too (F-022), as on the desktop (packages/ui/src/Shell.tsx),
// once this phone's connection writes, connected and granted (`gatewayOwnsUnread`): a task opened
// on read access is read there after the approval. Only the task the chat opened, on the gateway
// it was opened on, and only while the app is in the foreground. The opening's read counts once
// the gateway has it; later, a new reply while the chat is open is read again, one another device
// marked unread stays so, and a refresh that changes neither sends nothing. A reply that lands
// while a read is out leaves the task unread with no marker, as it was: once that read lands, the
// task is read again if it has something newer than the read was sent for. A chat opened before
// the gateway had named itself belongs to the first name that connection gives (`useOpenedOn`),
// which is also the one gateway its Send goes to.

import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ConnectionState,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import {
  createContext,
  createRef,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import type { Route } from "./navigation.ts";
import { gatewayOwnsUnread } from "./presentation/access.ts";

const onAppState = (changed: () => void) => {
  const subscription = AppState.addEventListener("change", changed);
  return () => subscription.remove();
};
const inForeground = () => AppState.currentState === "active";

/**
 * The gateway a screen was opened on: the connection's stamp then, or, opened before the gateway
 * had named itself, the first name that same connection gives.
 */
export function useOpenedOn(
  connection: Pick<ConnectionState, "gatewayId" | "target">,
): GatewayStamp {
  const [opened, setOpened] = useState(() => gatewayStamp(connection));
  if (
    opened.gatewayId === null &&
    connection.gatewayId !== null &&
    connection.target === opened.target
  ) {
    const named = gatewayStamp(connection);
    setOpened(named);
    return named;
  }
  return opened;
}

// A reconnect can remount the chat. Only navigating to the task again starts a new visit.
export function useTaskVisit(route: Route) {
  return useMemo(
    () =>
      route.name === "task" || route.name === "new"
        ? { key: route.key, keptUnread: createRef<boolean>() }
        : null,
    [route],
  );
}

export const TaskVisit = createContext<ReturnType<typeof useTaskVisit>>(null);

export function useGatewayRead(
  connection: ConnectionState,
  task: Task,
  ready: boolean,
  send: (command: BridgeCommand) => Promise<unknown>,
): void {
  const visit = useContext(TaskVisit);
  const foreground = useSyncExternalStore(onAppState, inForeground);
  const openedOn = useOpenedOn(connection);
  const may =
    ready &&
    foreground &&
    gatewayOwnsUnread(connection) &&
    sameStamp(openedOn, gatewayStamp(connection));
  const opened = useRef(false);
  // The task list can show the read before the engine answers the request.
  const reading = useRef(false);
  // The task as it is now, and whether it may be read, for a read that lands later.
  const now = useRef({ task, may });
  useEffect(() => {
    now.current = { task, may };
    return () => void (now.current = { task, may: false });
  });
  const unread = task.unread === true;
  const marker = task.unreadMarker ?? null;
  useEffect(() => {
    if (!may || reading.current || (opened.current && !(unread && marker === null))) return;
    const read = (asked: Task) => {
      if (visit?.key === asked.key && visit.keptUnread.current) return;
      reading.current = true;
      void send({ type: "markTask", key: asked.key, unread: false, opened: true }).then(
        () => {
          reading.current = false;
          opened.current = true;
          const { task: latest, may: still } = now.current;
          if (
            still &&
            latest.key === asked.key &&
            (latest.updatedAt ?? 0) > (asked.updatedAt ?? 0) &&
            latest.unread &&
            (latest.unreadMarker ?? null) === null
          )
            read(latest);
        },
        () => {
          reading.current = false;
        },
      );
    };
    read(now.current.task);
  }, [may, unread, marker, task.key, send, visit]);
}
