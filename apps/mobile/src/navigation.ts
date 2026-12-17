// The phone routes, their Back destinations, and what each pane shows.

import {
  botMainConversation,
  botMainConversationKey,
  type ClawtrateState,
  type ConnectionError,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import type { Tap } from "./host/push.ts";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import { screenFor } from "../../../packages/ui/src/screen.ts";

export type ProfileRoute = GatewayStamp & {
  name: "profile";
  botId: string;
  page: "overview" | "usage" | "files";
  fromHome?: true;
  fromChat?: Extract<Route, { name: "task" | "new" }>;
};

export type RoutinesRoute = {
  name: "routines";
  botId: string;
  target: number;
  gatewayId: string | null;
  id: string | null;
  profile?: ProfileRoute;
};

export type WorkList = "home" | "all";

type TaskConversationRoute = {
  name: "task";
  botId: string;
  key: string;
  from?: "search" | "message" | WorkList;
  question?: string | null;
  main?: true;
};

export type Route =
  | { name: "home" }
  | { name: "all" }
  | { name: "bot"; botId: string }
  | ProfileRoute
  | RoutinesRoute
  | { name: "task"; botId: string; key: string; from: "routines"; routine: RoutinesRoute }
  /**
   * `from: "search"` when Search opened it: Back goes to Search. `from: "message"` when a card's
   * "Open in <bot>" opened it over another chat: Back goes to that chat.
   */
  | TaskConversationRoute
  /** A new task under a bot: `key` once its first message created it. */
  | { name: "new"; botId: string; key: string | null; from?: WorkList };

export const HOME: Route = { name: "home" };

type ConversationLists = Pick<ClawtrateState, "tasksByBot">;

/** Home, pinned bots and bot results all address the main conversation directly. */
export function mainRoute(state: ConversationLists, botId: string, from?: "search"): Route {
  return {
    name: "task",
    botId,
    key: botMainConversationKey(botId, state.tasksByBot[botId]),
    main: true,
    ...(from ? { from } : {}),
  };
}

/** An explicitly addressed conversation keeps its key and its way back. */
export function conversationRoute(
  state: ConversationLists,
  target: { botId: string; key: string },
  from?: "search" | "message" | WorkList,
): TaskConversationRoute {
  const { botId, key } = target;
  const main = key === botMainConversationKey(botId, state.tasksByBot[botId]);
  return { name: "task", botId, key, ...(from ? { from } : {}), ...(main ? { main: true } : {}) };
}

/**
 * Where a tapped notification opens (docs/design/push.md, 4.3): its task, once the engine it names
 * is the one connected and lists it; Home when another is connected or the task is gone; null until
 * the connection and its task list can tell. The task opens only from that engine's own list, so a
 * wrong id from the sender can't open another engine's task.
 */
export function tappedRoute(
  tap: Tap,
  state: Pick<ClawtrateState, "connection" | "discovery" | "tasksByBot">,
): Route | null {
  const { connection, discovery } = state;
  if (connection.status !== "connected" || connection.gatewayId === null) return null;
  if (connection.gatewayId !== tap.engineId) return HOME;
  const read = discovery.tasksRead;
  if (
    read?.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  const listed = state.tasksByBot[tap.botId]?.some((task) => task.key === tap.taskId);
  return listed ? conversationRoute(state, { botId: tap.botId, key: tap.taskId }) : HOME;
}

/** A main conversation can be opened before the gateway lists its session. */
export function routeTask(state: ConversationLists, route: Route): Task | undefined {
  if (route.name === "new") return route.key ? startedTask(route.botId, route.key) : undefined;
  if (route.name !== "task") return undefined;
  const tasks = state.tasksByBot[route.botId];
  const listed = tasks?.find((task) => task.key === route.key);
  if (listed || !("main" in route && route.main)) return listed;
  const main = botMainConversation(route.botId, tasks);
  return main.key === route.key ? main : undefined;
}

/** Where Back goes. */
export function back(route: Route): Route {
  switch (route.name) {
    case "task":
      if (route.from === "routines") return route.routine;
      if (route.from === "all" || route.from === "home") return { name: route.from };
      if (route.from === "search" || route.main) return HOME;
      return { name: "bot", botId: route.botId };
    case "profile":
      if (route.page !== "overview") return { ...route, page: "overview" };
      return route.fromChat ?? (route.fromHome ? HOME : { name: "bot", botId: route.botId });
    case "routines":
      return route.id === null
        ? (route.profile ?? { name: "bot", botId: route.botId })
        : { ...route, id: null };
    case "new":
      if (route.from) return { name: route.from };
      return { name: "bot", botId: route.botId };
    default:
      return HOME;
  }
}

/** A reconnect can name a replacement at the same address. */
export function sameRoutineGateway(route: GatewayStamp, connection: ClawtrateState["connection"]) {
  return (
    route.target === connection.target &&
    (connection.gatewayId === null || route.gatewayId === connection.gatewayId)
  );
}

/** A route whose bot or task the gateway no longer lists falls back to what still exists. */
export function current(route: Route, state: ClawtrateState): Route {
  if (route.name === "home" || route.name === "all") return route;
  const botListed = state.bots.some((bot) => bot.id === route.botId);
  if (
    route.name === "task" &&
    route.from === "routines" &&
    (!botListed ||
      !sameRoutineGateway(route.routine, state.connection) ||
      (state.discovery.status === "ready" &&
        !state.tasksByBot[route.botId]?.some((task) => task.key === route.key)))
  )
    return current(route.routine, state);
  if (!botListed) return HOME;
  if (
    (route.name === "routines" || route.name === "profile") &&
    !sameRoutineGateway(route, state.connection)
  )
    return { name: "bot", botId: route.botId };
  // A new task is its task once the list has it.
  if (route.name === "new")
    return route.key && state.tasksByBot[route.botId]?.some((t) => t.key === route.key)
      ? { ...route, name: "task", key: route.key }
      : route;
  if (route.name === "task") {
    if ("main" in route && route.main) {
      if (route.from === undefined && !routeTask(state, route))
        return mainRoute(state, route.botId);
      return routeTask(state, route) ? route : back(route);
    }
    const tasks = state.tasksByBot[route.botId];
    // Tasks still loading keep the chat open; a task the list dropped goes back to it.
    if (tasks && state.discovery.status === "ready" && !tasks.some((t) => t.key === route.key))
      return back(route);
  }
  return route;
}

/**
 * New task for a bot: its empty chat; pressed again while that chat is open and no message has
 * created its task yet, the same screen, so a creation it is making still opens its task there.
 */
export function newTask(now: Route, botId: string, from?: WorkList): Route {
  return now.name === "new" && now.botId === botId && now.key === null
    ? now
    : { name: "new", botId, key: null, ...(from ? { from } : {}) };
}

/** A task this device has just created, as its chat shows it until the gateway's list has it. */
export function startedTask(botId: string, key: string): Task {
  return {
    key,
    botId,
    sessionId: null,
    title: COMPOSER_WORDS.newTaskTitle,
    preview: null,
    updatedAt: null,
    status: "idle",
    unread: false,
  };
}

export type EngineConnectView = "connecting" | "cant-reach" | "versions";

/** On the engine, which connection screen. Can't reach stays through redials (`unreached`). */
export function engineConnectView(
  state: ClawtrateState,
  mismatch: ConnectionError | null,
  unreached: boolean,
): EngineConnectView {
  if (mismatch) return "versions";
  const { status } = state.connection;
  if (status === "connected" || status === "idle") return "connecting";
  return status === "connecting" && !unreached ? "connecting" : "cant-reach";
}

/**
 * The protocol mismatch to keep on screen: set when the gateway answers one,
 * kept while a retry repeats the handshake, dropped once a handshake
 * succeeds, a pairing starts or the person chooses another gateway.
 */
export function keptMismatch(
  state: ClawtrateState,
  kept: ConnectionError | null,
): ConnectionError | null {
  const { status, error } = state.connection;
  if (error?.code === "PROTOCOL_MISMATCH") return error;
  if (kept && (status === "connected" || status === "idle" || status === "pairing")) return null;
  return kept;
}

/** The app is past the connection screens. */
export function inShell(state: ClawtrateState, mismatch: ConnectionError | null): boolean {
  return !mismatch && screenFor(state) === "shell";
}

export function recentVisits(previous: string[], key: string): string[] {
  return [key, ...previous.filter((other) => other !== key)].slice(0, 6);
}
