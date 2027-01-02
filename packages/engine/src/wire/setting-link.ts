import type { ChatServiceName } from "@clawtrate/core/chat-service";
import { AGENT_NAMES } from "./subscription-name.ts";

/** A reply may point at a control. No URL can give the control a value. */
export const SETTING_LABELS = {
  "mac-level": "Open View and control",
  "ask-first": "Open Ask before changes",
  "run-limit": "Open Runs a day",
  "week-limit": "Open Weekly limit",
  "fast-mode": "Open Fast mode",
  rules: "Open Rules",
  "shared-skill": "Open Shared skill",
  delete: "Open Delete bot",
  messages: "Open Messages from other bots",
  "runs-on": "Open Runs on",
  routine: "Open in Routines",
  personality: "Open Personality",
} as const;

export type SettingLink = {
  engine: string;
  part: keyof typeof SETTING_LABELS;
  botId: string;
  skill?: string;
  routineId?: string;
};

const segment = (value: string) =>
  encodeURIComponent(value).replaceAll("(", "%28").replaceAll(")", "%29");

export function settingAddress({ engine, part, botId, skill, routineId }: SettingLink): string {
  const item = part === "routine" ? routineId : skill;
  return `clawtrate-setting:${part}/${segment(engine)}/${segment(botId)}${item === undefined ? "" : "/" + segment(item)}`;
}

export function parseSettingAddress(value: string): SettingLink | null {
  if (!value.startsWith("clawtrate-setting:") || value.length > 4096) return null;
  const [part, engine, bot, item, extra] = value.slice("clawtrate-setting:".length).split("/");
  if (
    !part ||
    !Object.hasOwn(SETTING_LABELS, part) ||
    !engine ||
    !bot ||
    extra !== undefined ||
    (part === "shared-skill" || part === "routine") !== (item !== undefined) ||
    item === ""
  )
    return null;
  try {
    const link = {
      engine: decodeURIComponent(engine),
      part: part as SettingLink["part"],
      botId: decodeURIComponent(bot),
      ...(part === "shared-skill" && { skill: decodeURIComponent(item!) }),
      ...(part === "routine" && { routineId: decodeURIComponent(item!) }),
    };
    if (/[\p{Cc}]/u.test(link.engine + link.botId + (link.skill ?? link.routineId ?? "")))
      return null;
    return settingAddress(link) === value ? link : null;
  } catch {
    return null;
  }
}

/** Pages independent of a bot. A saved computer and a speech service belong to one app. */
export const PLACE_LABELS = {
  connect: "Open Connect a phone or computer",
  "current-computer": "Open this computer",
  computer: "Open computer",
  "paired-devices": "Open Paired devices",
  invite: "Open Invite",
  "add-computer": "Open Add a computer",
  subscription: "Open subscription",
  "confirm-folder": "Open Confirm the folder",
  agent: "Open agent setup",
  subscriptions: "Open Subscriptions",
  "add-subscription": "Open Add account",
  "speech-key": "Open speech key",
  usage: "Open Usage",
  appearance: "Open Appearance",
  updates: "Open Updates",
  connections: "Open Connections",
  "deleted-bots": "Open Deleted bots",
  "folder-access": "Open System Settings",
} as const;

/** What the button to one service under Connections says: adding it, or its links. */
const SERVICE_LABELS: Readonly<Record<ChatServiceName, string>> = {
  slack: "Open Slack in Connections",
  discord: "Open Discord in Connections",
};
const isService = (value: unknown): value is ChatServiceName =>
  typeof value === "string" && Object.hasOwn(SERVICE_LABELS, value);

export const placeLabel = (target: PlaceTarget): string =>
  target.place === "connections" && target.service
    ? SERVICE_LABELS[target.service]
    : PLACE_LABELS[target.place];

export type PlaceTarget =
  | { place: "connections"; service?: ChatServiceName }
  | { place: "computer" | "speech-key"; app: string; id: string }
  | { place: "subscription" | "confirm-folder" | "agent"; id: string }
  | { place: "add-computer" | "appearance" | "updates"; app?: string }
  | {
      place:
        | "current-computer"
        | "connect"
        | "paired-devices"
        | "invite"
        | "subscriptions"
        | "add-subscription"
        | "usage"
        | "deleted-bots"
        | "folder-access";
    };
export type PlaceLink = PlaceTarget & { engine: string };

const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value);

/** Validate receipts as well as Markdown. Never pass through extra fields from either. */
export function isPlaceTarget(value: unknown): value is PlaceTarget {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "place")) return false;
  const { place, app, id, service } = value as Record<string, unknown>;
  const fields = Object.keys(value).length;
  switch (place) {
    case "computer":
    case "speech-key":
      return (
        fields === 3 &&
        identifier(app) &&
        identifier(id) &&
        (place === "computer" || id === "openai" || id === "elevenlabs")
      );
    case "agent":
    case "subscription":
    case "confirm-folder":
      return (
        fields === 2 && identifier(id) && (place !== "agent" || Object.hasOwn(AGENT_NAMES, id))
      );
    case "add-computer":
    case "appearance":
    case "updates":
      return fields === 1 || (fields === 2 && identifier(app));
    case "connections":
      return fields === 1 || (fields === 2 && isService(service));
    case "connect":
    case "current-computer":
    case "paired-devices":
    case "invite":
    case "subscriptions":
    case "add-subscription":
    case "usage":
    case "deleted-bots":
    case "folder-access":
      return fields === 1;
    default:
      return false;
  }
}

const prefix = "clawtrate-setting:place/";
export function placeAddress({ engine, ...target }: PlaceLink): string | null {
  if (!identifier(engine) || !isPlaceTarget(target)) return null;
  const app = "app" in target && target.app ? "/" + target.app : "";
  const id = "id" in target ? "/" + target.id : "";
  return prefix + target.place + "/" + engine + app + id;
}

/**
 * The Markdown link to a place. A service is its title, not part of its address: an app that
 * doesn't know that title opens the page.
 */
export function placeLink(link: PlaceLink): string | null {
  const address = placeAddress(link);
  const title = link.place === "connections" && link.service ? ` "${link.service}"` : "";
  return address && `[${placeLabel(link)}](${address}${title})`;
}

export function parsePlaceAddress(value: string, title?: string): PlaceLink | null {
  if (!value.startsWith(prefix) || value.length > 512) return null;
  const [place, engine, first, second] = value.slice(prefix.length).split("/");
  if (!identifier(engine)) return null;
  const target =
    place === "computer" || place === "speech-key"
      ? { place, app: first, id: second }
      : first === undefined
        ? { place, ...(place === "connections" && isService(title) && { service: title }) }
        : place === "agent" || place === "subscription" || place === "confirm-folder"
          ? { place, id: first }
          : { place, app: first };
  if (!isPlaceTarget(target)) return null;
  const link = { engine, ...target };
  return placeAddress(link) === value ? link : null;
}
