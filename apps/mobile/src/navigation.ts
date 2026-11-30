// Which screen the iPhone app shows. The connection screens come first; once
// the gateway's bots have loaded, the app is three screens deep
// (docs/design/visual-language.md, section 12): Home, a bot's task list, a
// task's chat. Back goes from the chat to the task list and from there to
// Home, whatever the bot's number of tasks. iPhone Duo unfolded shows the
// same route as two panes, the list beside the chat (`panesFor`), so folding
// and unfolding keep the open bot and task. A new task opens as its bot's
// empty chat; once its first message has created it, the route names it, and
// the chat shows it until the gateway's list has it, and from then on it is
// that task's route. Search is pushed over Home (docs/design/search.md, section 11): while it
// is in the stack, Home's place shows it, and a task opened from it goes Back to it, past its
// bot's tasks; on iPhone Duo unfolded it stays beside that task's chat. "Open in <bot>" on a
// Messaged card pushes that task's chat over the one it was chosen in, which stays under it, and
// Back goes to it (`opened`, `backFrom`), as does the task on top going (`dropped`, `afterGone`).
// Pure, so the unit tests cover it.

import type { ClawtrateState, ConnectionError, GatewayStamp, Task } from "@clawtrate/core";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import { screenFor } from "../../../packages/ui/src/screen.ts";

export type ProfileRoute = GatewayStamp & {
  name: "profile";
  botId: string;
  page: "overview" | "usage" | "files";
  fromHome?: true;
};

export type RoutinesRoute = {
  name: "routines";
  botId: string;
  target: number;
  gatewayId: string | null;
  id: string | null;
  profile?: ProfileRoute;
};

export type Route =
  | { name: "home" }
  | { name: "bot"; botId: string }
  | ProfileRoute
  | RoutinesRoute
  | { name: "task"; botId: string; key: string; from: "routines"; routine: RoutinesRoute }
  /**
   * `from: "search"` when Search opened it: Back goes to Search. `from: "message"` when a card's
   * "Open in <bot>" opened it over another chat: Back goes to that chat (`backFrom`).
   */
  | { name: "task"; botId: string; key: string; from?: "search" | "message" }
  /** A new task under a bot: `key` once its first message created it. */
  | { name: "new"; botId: string; key: string | null };

export const HOME: Route = { name: "home" };

/** Where Back goes. */
export function back(route: Route): Route {
  switch (route.name) {
    case "task":
      if (route.from === "routines") return route.routine;
      return route.from === "search" ? HOME : { name: "bot", botId: route.botId };
    case "profile":
      if (route.page !== "overview") return { ...route, page: "overview" };
      return route.fromHome ? HOME : { name: "bot", botId: route.botId };
    case "routines":
      return route.id === null
        ? (route.profile ?? { name: "bot", botId: route.botId })
        : { ...route, id: null };
    case "new":
      return { name: "bot", botId: route.botId };
    default:
      return HOME;
  }
}

/** The task whose chat a route shows: a task's, or a new task's once its first message made it. */
export function chatOf(route: Route): string | null {
  return route.name === "task" || route.name === "new" ? route.key : null;
}

/**
 * "Open in <bot>" from the chat on `now`: the task's route, opened from a message, and the chat to
 * keep under it, which Back goes to, as it would have gone back itself. A task just created here is
 * kept as its route has it. One chat is kept: a task opened from the one on top keeps that one, and
 * the one under it goes. From the chat that the one on top was opened from, it is Back.
 */
export function opened(
  now: Route,
  under: Route | null,
  target: { botId: string; key: string },
): { route: Route; under: Route | null } {
  const key = chatOf(now);
  if (key === null || key === target.key) return { route: now, under };
  if (now.name === "task" && now.from === "message" && under && chatOf(under) === target.key)
    return { route: under, under: null };
  const route: Route = { name: "task", botId: target.botId, key: target.key, from: "message" };
  if (now.name !== "task") return { route, under: now };
  const { botId } = now;
  return {
    route,
    under: now.from === "search" || now.from === "routines" ? now : { name: "task", botId, key },
  };
}

/** Where Back goes from `route`, with the chat a message opened it over, if one is kept. */
export function backFrom(route: Route, under: Route | null): Route {
  return route.name === "task" && route.from === "message" && under ? under : back(route);
}

/**
 * Where a task's chat goes once its task is gone, archived or deleted here or no longer listed:
 * to the chat a message opened it over, when one is kept, and else to its bot's tasks. Its own
 * route is let go, so the list holding the task again doesn't bring its chat back.
 */
export function afterGone(route: Route, under: Route | null): Route {
  if (route.name !== "task") return route;
  return route.from === "message" && under
    ? under
    : route.from === "routines"
      ? route.routine
      : { name: "bot", botId: route.botId };
}

/** The chat to go back to when the task a message opened over it is no longer listed; else null. */
export function dropped(route: Route, under: Route | null, state: ClawtrateState): Route | null {
  if (route.name !== "task") return null;
  if (route.from === "routines") {
    const found = current(route, state);
    return found === route ? null : found;
  }
  if (route.from !== "message" || !under) return null;
  const gone =
    state.discovery.status === "ready" &&
    !state.tasksByBot[route.botId]?.some((task) => task.key === route.key);
  return gone || current(route, state) !== route ? afterGone(route, under) : null;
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
  if (route.name === "home") return route;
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
      ? { name: "task", botId: route.botId, key: route.key }
      : route;
  if (route.name === "task") {
    const tasks = state.tasksByBot[route.botId];
    // Tasks still loading keep the chat open; a task the list dropped goes back to it.
    if (tasks && state.discovery.status === "ready" && !tasks.some((t) => t.key === route.key))
      return { name: "bot", botId: route.botId };
  }
  return route;
}

/** The route to keep: a new task the list has is that task from now on, also if the list later drops it. */
export function settled(route: Route, state: ClawtrateState): Route {
  const found = current(route, state);
  if (route.name === "routines" && !sameRoutineGateway(route, state.connection)) return found;
  if (route.name === "profile") return found;
  return route.name === "new" && found.name === "task" ? found : route;
}

/** Keep Back pointed at a task only until a confirmed list drops it. */
export function settledUnder(under: Route, state: ClawtrateState): Route {
  if (
    under.name === "task" &&
    state.discovery.status === "ready" &&
    !state.tasksByBot[under.botId]?.some((task) => task.key === under.key)
  )
    return current(back(under), state);
  return settled(under, state);
}

/**
 * New task for a bot: its empty chat; pressed again while that chat is open and no message has
 * created its task yet, the same screen, so a creation it is making still opens its task there.
 */
export function newTask(now: Route, botId: string): Route {
  return now.name === "new" && now.botId === botId && now.key === null
    ? now
    : { name: "new", botId, key: null };
}

/**
 * Where a task creation that ended goes: its chat, over the new task's screen it was asked
 * from only. One that ends later never replaces a screen the person has opened since.
 */
export function created(from: Route, key: string): (now: Route) => Route {
  return (now) =>
    now === from && from.name === "new" ? { name: "new", botId: from.botId, key } : now;
}

/**
 * What a route shows. One screen at a time: the chat for a task, else the
 * list (Home, or Search while it is in the stack, or the bot's tasks). Side by
 * side: the list (the bot's tasks for a bot or a task, Search for a task it
 * opened, else Home or Search) and the chat pane, with the task's chat or,
 * with no task open, the words that say so.
 */
export function panesFor(
  route: Route,
  split: boolean,
  searching = false,
): {
  list: "home" | "search" | "bot" | null;
  chat: "task" | "routines" | "profile" | "none" | null;
} {
  const home = searching ? "search" : "home";
  const list =
    route.name === "home" ? home : route.name === "task" && route.from === "search" ? home : "bot";
  const chat = route.name === "task" || route.name === "new";
  if (route.name === "routines" || route.name === "profile") {
    const profile = route.name === "profile" ? route : route.profile;
    return { list: split ? (profile?.fromHome ? home : "bot") : null, chat: route.name };
  }
  if (!split) return chat ? { list: null, chat: "task" } : { list, chat: null };
  return { list, chat: chat ? "task" : "none" };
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

export type ConnectView = "welcome" | "address" | "setup" | "pairing" | "protocol";

/**
 * Which connection screen: the protocol notice for a gateway on another
 * protocol (kept while Retry repeats the handshake), the pairing screen while
 * the device waits for approval, the step list while it connects and loads,
 * the address form once the person chose to connect or something failed, and
 * else the welcome screen.
 */
export function connectView(
  state: ClawtrateState,
  mismatch: ConnectionError | null,
  addressOpen: boolean,
): ConnectView {
  const { connection, discovery } = state;
  if (mismatch) return "protocol";
  if (connection.status === "pairing" && connection.pairing) return "pairing";
  const loadingBots = connection.status === "connected" && discovery.status === "loading";
  if (loadingBots || connection.status === "connecting") return "setup";
  if (addressOpen || connection.error) return "address";
  // A gateway kept but not connected (from an earlier install, or after
  // Disconnect) is offered on the welcome screen, never reopened by itself.
  if (connection.status === "disconnected") return "welcome";
  if (connection.gatewayUrl) return "address";
  return "welcome";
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
