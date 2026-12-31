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
import { createKept } from "./presentation/kept.ts";

const onAppState = (changed: () => void) => {
  const subscription = AppState.addEventListener("change", changed);
  return () => subscription.remove();
};
const inForeground = () => AppState.currentState === "active";

export function namedStamp(
  opened: GatewayStamp,
  connection: Pick<ConnectionState, "gatewayId" | "target">,
): GatewayStamp {
  return opened.gatewayId === null &&
    connection.gatewayId !== null &&
    connection.target === opened.target
    ? gatewayStamp(connection)
    : opened;
}

/**
 * The gateway a screen was opened on: the connection's stamp then, or, opened before the gateway
 * had named itself, the first name that same connection gives.
 */
export function useOpenedOn(
  connection: Pick<ConnectionState, "gatewayId" | "target">,
): GatewayStamp {
  const [opened, setOpened] = useState(() => gatewayStamp(connection));
  const named = namedStamp(opened, connection);
  if (named !== opened) setOpened(named);
  return named;
}

type Opening = { marker: number | null; read: boolean; through?: number | undefined };

// Back uncovers the same route. Opening that task again creates a new one.
export function useTaskVisit(shown: Route) {
  const [opening] = useState(() => createKept<Route, Opening>());
  const profile =
    shown.name === "profile" ? shown : shown.name === "routines" ? shown.profile : null;
  const route = profile?.fromChat ?? shown;
  return useMemo(() => {
    if (route.name !== "task" && route.name !== "new") return null;
    return {
      key: route.key,
      keptUnread: createRef<boolean>(),
      open: (marker: number | null) => opening(route, null, [], () => ({ marker, read: false })),
    };
  }, [opening, route]);
}

export const TaskVisit = createContext<ReturnType<typeof useTaskVisit>>(null);

export function useGatewayRead(
  connection: ConnectionState,
  task: Task,
  ready: boolean,
  send: (command: BridgeCommand) => Promise<unknown>,
  onRead?: (task: Task) => void,
): void {
  const visit = useContext(TaskVisit);
  const foreground = useSyncExternalStore(onAppState, inForeground);
  const openedOn = useOpenedOn(connection);
  const readingHere =
    ready &&
    foreground &&
    connection.status === "connected" &&
    sameStamp(openedOn, gatewayStamp(connection));
  const may = readingHere && gatewayOwnsUnread(connection);
  const marker = task.unreadMarker ?? null;
  const local = useRef<Opening>({ marker, read: false });
  // The task list can show the read before the engine answers the request.
  const reading = useRef(false);
  // The task as it is now, and whether it may be read, for a read that lands later.
  const now = useRef({ task, may });
  useEffect(() => {
    now.current = { task, may };
    return () => void (now.current = { task, may: false });
  });
  const unread = task.unread === true;
  useEffect(() => {
    // History can still be loading when another device marks the task unread.
    const opened = visit?.key === task.key ? visit.open(marker) : local.current;
    if (!readingHere || (marker !== null && marker !== opened.marker)) return;
    onRead?.(task);
    if (!may || reading.current) return;
    if (opened.read && (!unread || (marker !== null && task.readThrough === opened.through)))
      return;
    const read = (asked: Task) => {
      if (visit?.key === asked.key && visit.keptUnread.current) return;
      reading.current = true;
      void send({
        type: "markTask",
        key: asked.key,
        unread: false,
        opened: true,
        ...(asked.unreadMarker != null && { unreadMarker: asked.unreadMarker }),
        ...(asked.readThrough !== undefined && { readThrough: asked.readThrough }),
      }).then(
        () => {
          reading.current = false;
          opened.read = true;
          opened.through = asked.readThrough;
          const { task: latest, may: still } = now.current;
          if (
            still &&
            latest.key === asked.key &&
            latest.unread &&
            (latest.unreadMarker == null || latest.unreadMarker === asked.unreadMarker) &&
            ((latest.readThrough ?? 0) > (asked.readThrough ?? 0) ||
              (latest.updatedAt ?? 0) > (asked.updatedAt ?? 0))
          )
            read(latest);
        },
        () => {
          reading.current = false;
        },
      );
    };
    read(now.current.task);
  }, [readingHere, may, unread, marker, task, send, visit, onRead]);
}
