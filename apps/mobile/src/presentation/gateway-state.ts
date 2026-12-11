// The connection's state and its problem, as Settings' Gateway pane names them
// (F-227).

import type { ConnectionState } from "@clawtrate/core";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { machineName } from "../../../../packages/ui/src/format.ts";
import { tailscaleAddress } from "../../../../packages/ui/src/tailscale.ts";
import { machineOf } from "../engine-link.ts";
import { ENGINE_CONNECT_WORDS, failureTitle, pairingGateway } from "./connect-words.ts";

export const GATEWAY_APPEARANCE = {
  connected: { label: "Connected", dot: "connected" },
  pairing: { label: "Pairing pending", dot: "connecting" },
  disconnected: { label: "Disconnected", dot: "disconnected" },
  idle: { label: "Not connected", dot: "disconnected" },
  offline: { label: "Offline", dot: "error" },
  connecting: { label: "Connecting", dot: "connecting" },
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

/** The connection's state as understood by the Gateway pane. */
export function gatewayState(connection: ConnectionState): keyof typeof GATEWAY_APPEARANCE {
  switch (connection.status) {
    case "connected":
      // Re-pairing: the gateway holds this device's new authorization until its owner decides.
      return connection.upgrade.status === "requesting" || connection.upgrade.status === "pending"
        ? "pairing"
        : "connected";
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
      // An attempt under way is connecting; waiting for the next one is offline.
      return connection.retryAt === null ? "connecting" : "offline";
  }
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
  disconnect: "Disconnect",
  useAnother: "Use another gateway",
  conversation: "Home and chats",
  channelChats: "Show external channel chats",
  gatewayBot: "Show the gateway's own bot",
} as const;

/** Settings › Machines on the engine, in the Mac's names. */
export const MACHINE_WORDS = {
  machines: "Machines",
  line: (name: string, connected: boolean) =>
    `${name} · ${connected ? "Connected" : "Can't reach right now"}`,
  backToSettings: "Back to Settings",
  backToMachines: "Back to Machines",
  forget: (name: string) => `Forget ${name}`,
  forgetTitle: (name: string) => `Forget ${name}?`,
  forgetMessage: (name: string) =>
    `This iPhone disconnects from ${name}. Your bots keep running there. To connect again, scan a new code from Clawtrate on your computer.`,
  loading: "Loading",
  loadFailed: "Couldn't load your machines. Press Try again.",
} as const;

/**
 * On the engine, the machine's name (`machineName`): its own once it let this phone in, else the
 * host its code named (`machineOf`); "your machine" only with neither.
 */
export function phoneMachine(
  connection: Pick<ConnectionState, "computer">,
  session?: { host: string },
): string {
  const told = connection.computer === "this computer" ? undefined : connection.computer;
  return machineName({ computer: told ?? (session && machineOf(session.host)) });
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
 * What the pane offers: Reconnect from Offline or Disconnected, Disconnect
 * (which keeps the pairing) while connected or trying to be, and Use another
 * gateway (which forgets this one) whenever there is a gateway.
 */
export function gatewayActions(connection: ConnectionState): {
  reconnect: boolean;
  disconnect: boolean;
  forget: boolean;
} {
  const state = gatewayState(connection);
  return {
    reconnect: state === "offline" || state === "disconnected",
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

/** The pairing note, once the gateway has confirmed the pairing: what it keeps, and the access held. */
export function pairingNote(connection: ConnectionState): string | null {
  if (!connection.paired || connection.gatewayUrl === null) return null;
  return `${pairingGateway(connection)} keeps this device's pairing while it is disconnected. This device ${canWrite(connection) ? "can read and send" : "can read"}.`;
}
