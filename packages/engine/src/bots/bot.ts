import { cleanText } from "@clawtrate/agents";
import {
  AGENTS,
  BOT_CREATE_CONTENT_MAX_BYTES,
  BOT_LABEL_MAX_CHARS,
  CLOSED_TO_MAX_BOTS,
  NOT_ONE_LINE,
  PERMISSIONS,
  PICTURE_FILES,
} from "../wire/frames.ts";
import type {
  BotAgent,
  BotClosedTo,
  BotPermissions,
  BotPicture,
  PictureDescription,
  PictureFile,
} from "../wire/frames.ts";
import { BotError, isDeviceName } from "./files.ts";

export {
  AGENTS,
  BOT_CREATE_CONTENT_MAX_BYTES,
  BOT_LABEL_MAX_CHARS,
  CLOSED_TO_MAX_BOTS,
  NOT_ONE_LINE,
  PERMISSIONS,
  PICTURE_FILES,
};
export type { BotAgent, BotClosedTo, BotPermissions, BotPicture, PictureDescription, PictureFile };

/** A bot's folder name, which is also its id. */
export const BOT_FOLDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FOLDER_MAX_CHARS = 40;
const NAME_MAX_CHARS = 80;
const TEXT_MAX_CHARS = 100;
/** The largest picture file a bot can be given. */
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
/** The longest base64 of a picture file. */
export const PICTURE_MAX_BASE64 = Math.ceil(PICTURE_MAX_BYTES / 3) * 4;

/** A picture as a caller gives it: a description, or the bytes of a PNG, JPEG or WebP file. */
export type PictureInput = PictureDescription | { bytes: Uint8Array };

/** The contents of a bot's `bot.json`. */
export interface Bot {
  id: string;
  name: string;
  /** The line under its name; absent when it has none. */
  label?: string;
  picture: BotPicture | null;
  agent: BotAgent;
  model: string | null;
  effort: string | null;
  /** Its turns run in the agent's faster, costlier mode only when true. */
  fast: boolean;
  permissions: BotPermissions;
  /** The other bots it takes no new task from; absent when everyone may message it. */
  closedTo?: BotClosedTo;
  createdAt: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Control characters, line breaks included.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= max &&
  !CONTROL.test(value);

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  list.includes(value as T);

const isPicture = (value: unknown): value is BotPicture =>
  isOneOf(PICTURE_FILES, value) ||
  (isObject(value) &&
    Object.keys(value).length === 2 &&
    isText(value.creature, TEXT_MAX_CHARS) &&
    isText(value.colour, TEXT_MAX_CHARS));

export function checkName(name: unknown): string {
  const trimmed = typeof name === "string" ? name.trim() : name;
  if (!isText(trimmed, NAME_MAX_CHARS))
    throw new BotError("invalid", "a bot's name is one line of text");
  return trimmed;
}

/** `name` with the first number from 2 after it that makes one not `taken`, cut to `max` for it. */
export function numberedName(
  name: string,
  taken: (name: string) => boolean,
  max = NAME_MAX_CHARS,
): string {
  for (let n = 2; ; n++) {
    let stem = "";
    for (const character of name) {
      if (stem.length + character.length + ` ${n}`.length > max) break;
      stem += character;
    }
    const numbered = `${stem.trimEnd()} ${n}`;
    if (!taken(numbered)) return numbered;
  }
}

/**
 * A bot's label, on every path that sets one: made one line and cut to `BOT_LABEL_MAX_CHARS`
 * characters as a person sees them (`cleanText`); null, or nothing left once cleaned, is none.
 */
export function checkLabel(label: unknown): string | null {
  if (label === null) return null;
  if (typeof label !== "string") throw new BotError("invalid", "a bot's label is text");
  const cleaned = cleanText(label, BOT_LABEL_MAX_CHARS);
  return cleaned === "" ? null : cleaned;
}

/** A label as `checkLabel` leaves one: what a `bot.json` may hold. */
const isLabel = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && checkLabel(value) === value;

/** The label field of a `Bot`: there only when it has one. */
export const withLabel = (label: string | null | undefined): { label?: string } =>
  label == null ? {} : { label };

/**
 * `closedTo` as a bot `id` keeps it: null for everyone (nothing, or an empty list), `all`, or the
 * ids of other bots, each once; undefined when it is none of these.
 */
function closedToOf(value: unknown, id: string): BotClosedTo | null | undefined {
  if (value === null || value === undefined) return null;
  if (value === "all") return "all";
  if (!Array.isArray(value) || value.length > CLOSED_TO_MAX_BOTS) return undefined;
  const ids = value as unknown[];
  const fine = ids.every(
    (each, index) =>
      typeof each === "string" &&
      BOT_FOLDER.test(each) &&
      !isDeviceName(each) &&
      each !== id &&
      ids.indexOf(each) === index,
  );
  if (!fine) return undefined;
  return ids.length === 0 ? null : (ids as string[]);
}

/** The `closedTo` a person gives bot `id`, as `closedToOf` keeps it, or why it is refused. */
export function checkClosedTo(value: unknown, id: string): BotClosedTo | null {
  const closedTo = closedToOf(value, id);
  if (closedTo !== undefined) return closedTo;
  throw new BotError(
    "invalid",
    `a bot is closed to "all" or to at most ${CLOSED_TO_MAX_BOTS} other bots, each named once by its id`,
  );
}

/** The closedTo field of a `Bot` or a shell's row: there only when it is set. */
export const withClosedTo = (
  closedTo: BotClosedTo | null | undefined,
): { closedTo?: BotClosedTo } => (closedTo == null ? {} : { closedTo });

/** Why nothing runs on, or moves to or from, a machine bots work on while remote turns are off. */
export const REMOTE_TURNS_OFF = "Running a bot on another computer isn't turned on yet.";

/** The home is null on a bot or database row and absent on a turn. */
export const worksElsewhere = (worksOn: string | null | undefined): boolean => worksOn != null;

/** Whether a bot closed to `closedTo` takes no new task from the bot `botId`. */
export const isClosedTo = (closedTo: BotClosedTo | null | undefined, botId: string): boolean =>
  closedTo === "all" || (closedTo?.includes(botId) ?? false);

export function checkSetting(value: unknown, what: string): string | null {
  if (value === null || isText(value, TEXT_MAX_CHARS)) return value;
  throw new BotError("invalid", `the ${what} is one short line of text`);
}

export function checkFast(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw new BotError("invalid", "fast is true or false");
}

export function checkOneOf<T extends string>(list: readonly T[], value: unknown, what: string): T {
  if (isOneOf(list, value)) return value;
  throw new BotError("invalid", `the ${what} is one of ${list.join(", ")}`);
}

/** The picture to store and, for bytes, the file to write. */
export function checkPicture(input: PictureInput): { picture: BotPicture; bytes?: Uint8Array } {
  if ("bytes" in input) {
    const { bytes } = input;
    if (!(bytes instanceof Uint8Array))
      throw new BotError("invalid", "a picture's bytes are a Uint8Array");
    if (bytes.byteLength > PICTURE_MAX_BYTES)
      throw new BotError("invalid", "the picture is too large");
    const picture = pictureFileFor(bytes);
    if (picture === undefined)
      throw new BotError("invalid", "a picture is a PNG, JPEG or WebP file");
    return { picture, bytes };
  }
  const picture = { creature: input.creature, colour: input.colour };
  if (!isPicture(picture))
    throw new BotError("invalid", "a picture's creature and colour are short lines of text");
  return { picture };
}

const startsWith = (bytes: Uint8Array, at: number, expected: number[]): boolean =>
  expected.every((byte, index) => bytes[at + index] === byte);

/** The file a picture is stored as, from its first bytes. */
function pictureFileFor(bytes: Uint8Array): PictureFile | undefined {
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "picture.png";
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return "picture.jpg";
  // "RIFF", four bytes of length, "WEBP".
  if (
    startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50])
  ) {
    return "picture.webp";
  }
  return undefined;
}

/** The folder a new bot of this name gets, before it is made unique. */
export function folderFor(name: string): string {
  const folder = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, FOLDER_MAX_CHARS)
    .replace(/^-+|-+$/g, "");
  return folder === "" ? "bot" : folder;
}

/**
 * The bot a `bot.json` describes, or undefined when it is not one or names another folder, or its
 * agent is not one of `kinds` (the offered agents unless a reader asks for more). A missing
 * picture, model, effort, fast, permissions or closedTo takes its default; a wrong one is not a bot.
 */
export function parseBot(
  text: string,
  folder: string,
  kinds: readonly string[] = AGENTS,
): Bot | undefined {
  const bot = parseBotSettings(text, kinds);
  return bot?.id === folder ? bot : undefined;
}

/** Read the identity in the file before deciding whether it belongs at this path. */
export function parseBotSettings(text: string, kinds: readonly string[]): Bot | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value)) return undefined;
  const { id, name, agent, createdAt } = value;
  if (typeof id !== "string" || !BOT_FOLDER.test(id) || isDeviceName(id)) return undefined;
  const label = value.label ?? null;
  const picture = value.picture ?? null;
  const model = value.model ?? null;
  const effort = value.effort ?? null;
  const fast = value.fast ?? false;
  // A file that names none is an older bot's, which never asked first: it keeps not asking.
  const permissions = value.permissions ?? "full";
  const closedTo = closedToOf(value.closedTo, id);
  if (
    !isText(name, NAME_MAX_CHARS) ||
    (label !== null && !isLabel(label)) ||
    !isOneOf(kinds, agent) ||
    !Number.isSafeInteger(createdAt) ||
    (picture !== null && !isPicture(picture)) ||
    (model !== null && !isText(model, TEXT_MAX_CHARS)) ||
    (effort !== null && !isText(effort, TEXT_MAX_CHARS)) ||
    typeof fast !== "boolean" ||
    !isOneOf(PERMISSIONS, permissions) ||
    closedTo === undefined
  ) {
    return undefined;
  }
  return {
    id,
    name,
    ...withLabel(label as string | null),
    picture,
    // One of `kinds`: a reader that asks for every known kind may get one this engine doesn't offer,
    // as the record keeps it; nothing writes such a bot.
    agent: agent as BotAgent,
    model,
    effort,
    fast,
    permissions,
    ...withClosedTo(closedTo),
    createdAt: createdAt as number,
  };
}

/** `bot.json` as the engine writes it. */
export function botJson(bot: Bot): string {
  const { id, name, label, picture, agent, model, effort, fast, permissions, closedTo, createdAt } =
    bot;
  const ordered = {
    id,
    name,
    ...withLabel(label),
    picture,
    agent,
    model,
    effort,
    fast,
    permissions,
    ...withClosedTo(closedTo),
    createdAt,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
