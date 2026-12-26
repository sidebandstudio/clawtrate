// The connection's state and its problem, as Settings' Gateway pane names them
// (F-227).

import type { ConnectionState } from "@clawtrate/core";
import { machineName, OFFLINE_TRYING_AGAIN } from "../../../../packages/ui/src/format.ts";
import { tailscaleAddress } from "../../../../packages/ui/src/tailscale.ts";
import { computerOf } from "../engine-link.ts";
import { ENGINE_CONNECT_WORDS, failureTitle } from "./connect-words.ts";

export const GATEWAY_APPEARANCE = {
  connected: { label: "Connected", dot: "connected" },
  pairing: { label: "Pairing pending", dot: "connecting" },
  disconnected: { label: "Disconnected", dot: "disconnected" },
  idle: { label: "Not connected", dot: "disconnected" },
  offline: { label: "Offline", dot: "error" },
  // Trying again by itself asks nothing of the person: grey, as amber is kept for what does
  // (docs/design/standard.md, rule 13).
  connecting: { label: "Connecting", dot: "off" },
  // Between its tries: grey for the same reason, with Reconnect to try at once.
  trying: { label: OFFLINE_TRYING_AGAIN, dot: "off" },
} as const;

/** The first-level row uses the saved name or hostname. The full address has its own detail. */
export function settingsGatewayName({ gatewayName, gatewayUrl }: ConnectionState): string {
  if (gatewayName) return gatewayName;
  if (!gatewayUrl) return "No gateway";
  try {
    return new URL(gatewayUrl).hostname || "Gateway";
  } catch {
    return "Gateway";
  }
}

/**
 * The connection's state as the status strip and the Settings button's dot show it: connecting
 * for as long as the app tries again by itself, offline only once it has stopped (#1435).
 */
export function stripState(connection: ConnectionState): keyof typeof GATEWAY_APPEARANCE {
  switch (connection.status) {
    case "connected":
      return "connected";
    case "pairing":
      return "pairing";
    case "disconnected":
      return "disconnected";
    case "idle":
      return "idle";
    case "error":
      return "offline";
    case "connecting":
    case "reconnecting":
      return "connecting";
  }
}

/** The connection's state as understood by the Gateway pane. */
export function gatewayState(connection: ConnectionState): keyof typeof GATEWAY_APPEARANCE {
  const state = stripState(connection);
  // An attempt under way is connecting; waiting for the next one is trying again.
  return state === "connecting" && connection.retryAt !== null ? "trying" : state;
}

/** The pane's error line: pairing rejected or expired, unreachable, protocol incompatible. */
export function gatewayProblem(
  connection: ConnectionState,
  /** On the engine, the machine's name (`phoneMachine`). */
  machine?: string,
): { title: string; message: string } | null {
  const error = connection.error;
  if (!error) return null;
  if (error.code === "PROTOCOL_MISMATCH") {
    return {
      title:
        machine === undefined
          ? "This gateway speaks another protocol"
          : ENGINE_CONNECT_WORDS.versions(machine),
      message: error.message,
    };
  }
  if (error.code === "PAIRING_ENDED") {
    return { title: failureTitle(error.code), message: error.message };
  }
  if (connection.status === "connected") return null;
  return {
    title:
      machine === undefined ? "Can't reach the gateway" : ENGINE_CONNECT_WORDS.cantReach(machine),
    message: [error.message, error.hint].filter(Boolean).join(" "),
  };
}

/** That the phone isn't connected: on the engine (`on`), to its machine. */
export const notConnected = (on?: string) => `Not connected to ${on ?? "the gateway"}.`;

/** The words used in Gateway and Conversation settings. */
export const SETTINGS_WORDS = {
  title: "Settings",
  close: "Close settings",
  gateway: "Gateway",
  version: "Version",
  access: "Access",
  address: "Address",
  noAddress: "None yet",
  state: "State",
  device: "This device",
  scopes: "Scopes in use",
  noScopes: "None while not connected",
  noneGranted: "None granted",
  reconnect: "Reconnect",
  conversation: "Home and chats",
  channelChats: "Show external channel chats",
  gatewayBot: "Show the gateway's own bot",
} as const;

/** Settings › Computers on the engine, in the Mac's names. */
export const MACHINE_WORDS = {
  machines: "Computers",
  line: (name: string, connected: boolean) =>
    `${name} · ${connected ? "Connected" : "Can't reach right now"}`,
  forget: (name: string) => `Forget ${name}`,
  forgetTitle: (name: string) => `Forget ${name}?`,
  forgetMessage: (name: string) =>
    `This iPhone disconnects from ${name}. Your bots keep running there. To connect again, scan a new code from Clawtrate on your computer.`,
  loading: "Loading",
  loadFailed: "Couldn't load your computers. Press Try again.",
} as const;

/**
 * On the engine, the machine's name (`machineName`): its own once it let this phone in, else the
 * session's (the last hello's, or its code's host); "your computer" only with neither.
 */
export function phoneMachine(
  connection: Pick<ConnectionState, "computer">,
  session?: { computer: string },
): string {
  const told = connection.computer === "this computer" ? undefined : connection.computer;
  return machineName({ computer: told ?? session?.computer });
}

/**
 * The connection screens' name for the machine: as `phoneMachine` names it, but "your computer"
 * where that would be the address its session was joined at.
 */
export function connectingMachine(
  connection: Pick<ConnectionState, "computer">,
  session?: { computer: string; host: string },
): string {
  const name = phoneMachine(connection, session);
  return session && name === computerOf(session.host) ? "your computer" : name;
}

/** This phone reaches the machine at `url` over Tailscale, else on the same Wi-Fi. */
export const overTailscale = (url: string | null): boolean => tailscaleAddress(url ?? "");

export const reachWords = (url: string | null): string =>
  overTailscale(url) ? "Over Tailscale" : "On your Wi-Fi";

/** Settings binds these device preferences to core state and bridge commands. */
export const DEVICE_SWITCHES = [
  {
    id: "channel-chats",
    label: SETTINGS_WORDS.channelChats,
    note: "Discord, Slack, and other channels.",
    stateKey: "showChannelChats",
    command: "setShowChannelChats",
  },
  {
    id: "gateway-bot",
    label: SETTINGS_WORDS.gatewayBot,
    note: "Include it on Home.",
    stateKey: "showGatewayBot",
    command: "setShowGatewayBot",
  },
] as const;

export type DeviceSwitch = (typeof DEVICE_SWITCHES)[number];

/**
 * What the pane offers: Reconnect while offline, between tries or after them, or disconnected,
 * Disconnect (which keeps the pairing) while connected or trying to be, and Use another
 * gateway (which forgets this one) whenever there is a gateway.
 */
export function gatewayActions(connection: ConnectionState): {
  reconnect: boolean;
  disconnect: boolean;
  forget: boolean;
} {
  const state = gatewayState(connection);
  return {
    reconnect: state === "offline" || state === "trying" || state === "disconnected",
    disconnect:
      connection.status === "connected" ||
      connection.status === "connecting" ||
      connection.status === "reconnecting",
    forget: connection.gatewayUrl !== null,
  };
}

/** The gateway's version and protocol, once the hello said them. */
export function serverWords(connection: ConnectionState): string | null {
  if (!connection.serverVersion) return null;
  return `OpenClaw ${connection.serverVersion}${connection.protocol !== null ? ` · protocol ${connection.protocol}` : ""}`;
}

/** The engine's version, as the Computer page says it. */
export const engineVersionWords = (version: string): string => `Clawtrate ${version}`;

/** What an engine session may do, in plain words, while connected. */
export function accessWords(connection: ConnectionState): string {
  if (connection.status !== "connected") return SETTINGS_WORDS.noScopes;
  const { scopes } = connection;
  if (scopes.includes("manage")) return "Everything";
  if (scopes.includes("operate")) return "Read and send";
  return scopes.includes("read") ? "Read only" : SETTINGS_WORDS.noneGranted;
}

/** The scopes the gateway granted, while connected. */
export function grantedWords(connection: ConnectionState): string {
  if (connection.status !== "connected") return SETTINGS_WORDS.noScopes;
  return connection.scopes.length > 0 ? connection.scopes.join(", ") : SETTINGS_WORDS.noneGranted;
}

/**
 * The gateway's address as Settings shows it: scheme, host, port and path, never
 * a user name, a password, a query or a fragment someone put in the address.
 */
export function addressWords(url: string | null): string {
  if (!url) return SETTINGS_WORDS.noAddress;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${path}`;
  } catch {
    return url.replace(/[?#].*$/, "").replace(/\/\/[^/@]*@/, "//");
  }
}
