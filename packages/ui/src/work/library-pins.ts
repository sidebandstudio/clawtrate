// Pins in a bot's Library, kept on this device only, as the rail's sort is: nothing goes to the
// gateway. They are kept per gateway, under the same scope as the rail's arrangement
// (`rosterScope`), and per bot, so a pin follows its file into every task of the bot that lists it
// and never into another bot's or another gateway's.
//
// What a pin holds is an allowlist of plain kinds, written here: the file's key (a path string of
// bounded length) and when it was pinned. The bot is in the preference's name. Nothing from a
// file's contents is kept.
//
// A file the task changed or read is pinned by its path in the bot's workspace, so a file moved
// or renamed is another file and its pin stays with the old path. A file handed over in the chat
// has no workspace path: its pin belongs to that handed file in that task and to nothing else.
// A document sent in several formats has one pin: it is pinned while any of its formats' keys is,
// so a pin kept on one format before stays, and a pin is kept under its first format's key.

import type { ChatFile, TaskFile, TaskFileList } from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";
import { readPreference, writePreference } from "../preferences.ts";
import { rosterScope } from "../roster.ts";

/** The most pins kept for one bot; past it, the oldest is dropped without a word. */
export const MAX_PINS = 100;

/** The longest key a pin keeps: a workspace path, its folder's path before it included. */
export const MAX_PIN_KEY_CHARS = 4096;

export type Pin = { key: string; at: number };

/** The preference key of one bot's pins on one gateway. */
export const pinsKey = (scope: string, botId: string) => `libraryPins:${scope}:${botId}`;

const WORKSPACE_PREFIX = "workspace:";
const taskPin = (taskKey: string, path: string) => `task:${taskKey}:${path}`;

/**
 * A whole path, a path in the bot's confirmed workspace, or a file in this task alone, with the
 * other computer it is on.
 */
export function taskFilePin(
  file: Pick<TaskFile, "path" | "workspacePath" | "worksOn">,
  list: Pick<TaskFileList, "root" | "folder">,
  taskKey: string,
): string | null {
  const at = file.workspacePath;
  let key: string;
  if (file.worksOn !== undefined) key = `on:${file.worksOn}:${taskKey}:${file.path}`;
  else if (at !== null && at.startsWith("/")) key = `path:${at}`;
  else if (at !== null && list.root) key = `path:${list.root.replace(/\/+$/, "")}/${at}`;
  // On the engine workspacePath is the display name, possibly shortened. path is exact and
  // relative to the bot's folder for files the engine confirms are inside it.
  else if (at !== null && list.folder.sameAsWorkspace) key = WORKSPACE_PREFIX + file.path;
  else key = taskPin(taskKey, file.path);
  return key.length > MAX_PIN_KEY_CHARS ? null : key;
}

/** Only the first key is written. An older engine pin still belongs to this task alone. */
type PinKeys = readonly [string, ...string[]];

export function matchingKeys(key: string, taskKey: string): PinKeys {
  if (!key.startsWith(WORKSPACE_PREFIX)) return [key];
  const previous = taskPin(taskKey, key.slice(WORKSPACE_PREFIX.length));
  return previous.length > MAX_PIN_KEY_CHARS ? [key] : [key, previous];
}

/** The pin key of a file handed over in the chat: that file in that task. */
export function sentFilePin(
  file: Pick<ChatFile, "artifactId" | "messageId" | "name">,
  taskKey: string,
): string | null {
  const key = file.artifactId
    ? `sent:${taskKey}:id:${file.artifactId}`
    : `sent:${taskKey}:message:${file.messageId ?? ""}:${file.name}`;
  return key.length > MAX_PIN_KEY_CHARS ? null : key;
}

/** The pins kept in `raw`, newest first: only well-formed ones, each key once, at most `MAX_PINS`. */
export function parsePins(raw: string | null): Pin[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const pins: Pin[] = [];
  for (const entry of value) {
    const { key, at } = (entry ?? {}) as { key?: unknown; at?: unknown };
    if (
      typeof key !== "string" ||
      key === "" ||
      key.length > MAX_PIN_KEY_CHARS ||
      typeof at !== "number" ||
      !Number.isFinite(at) ||
      seen.has(key)
    )
      continue;
    seen.add(key);
    pins.push({ key, at });
  }
  return pins.sort((a, b) => b.at - a.at).slice(0, MAX_PINS);
}

/** `pins` with `key` pinned now, first; the oldest past `MAX_PINS` dropped. */
export const withPin = (pins: readonly Pin[], key: string, at: number): Pin[] =>
  [{ key, at }, ...pins.filter((pin) => pin.key !== key)].slice(0, MAX_PINS);

/** `pins` without `keys`. */
export const withoutPins = (pins: readonly Pin[], keys: readonly string[]): Pin[] =>
  pins.filter((pin) => !keys.includes(pin.key));

// One list per gateway and bot, shared by every Library open on it.
const held = new Map<string, Pin[]>();
const listeners = new Set<() => void>();
const NONE: Pin[] = [];

/** Which gateway's pins: its identity, else its address; and the address's, to move from. */
export function pinScopes(connection: { gatewayId: string | null; gatewayUrl: string | null }): {
  scope: string | null;
  fallback: string | null;
} {
  const scope = rosterScope(connection);
  const fallback = connection.gatewayUrl
    ? rosterScope({ gatewayId: null, gatewayUrl: connection.gatewayUrl })
    : null;
  return { scope, fallback: fallback !== scope ? fallback : null };
}

/** One bot's pins on one gateway, newest first. Those kept under its address move to `scope`. */
export function readPins(scope: string, fallback: string | null, botId: string): Pin[] {
  const key = pinsKey(scope, botId);
  const known = held.get(key);
  if (known) return known;
  let raw = readPreference(key);
  // Pinned before the gateway gave its identity: the pins move to it.
  if (raw === null && fallback !== null) {
    const from = pinsKey(fallback, botId);
    raw = readPreference(from);
    if (raw !== null) {
      writePreference(key, raw);
      writePreference(from, null);
    }
  }
  const pins = parsePins(raw);
  held.set(key, pins);
  return pins;
}

function write(scope: string, botId: string, pins: Pin[]) {
  const key = pinsKey(scope, botId);
  held.set(key, pins);
  writePreference(
    key,
    pins.length === 0 ? null : JSON.stringify(pins.map(({ key, at }) => ({ key, at }))),
  );
  for (const listener of listeners) listener();
}

/** Match the newest of the file's pins without rewriting older keys on read. */
export function pinRank(pins: readonly Pin[], keys: PinKeys): number | undefined {
  const index = pins.findIndex((pin) => keys.includes(pin.key));
  return index === -1 ? undefined : index;
}

/** Pin the file or remove all its matching pins in one write. */
export function togglePin(
  scope: string,
  fallback: string | null,
  botId: string,
  keys: PinKeys,
  at: number,
): void {
  const pins = readPins(scope, fallback, botId);
  write(
    scope,
    botId,
    pinRank(pins, keys) === undefined ? withPin(pins, keys[0], at) : withoutPins(pins, keys),
  );
}

/** Drop the pins of `keys`, files that are gone; nothing is written when none is pinned. */
export function dropPins(
  scope: string,
  fallback: string | null,
  botId: string,
  keys: readonly string[],
): void {
  const pins = readPins(scope, fallback, botId);
  if (pins.some((pin) => keys.includes(pin.key))) write(scope, botId, withoutPins(pins, keys));
}

/** Forget what was read, so the next read is from storage again, as after a restart (tests). */
export function forgetHeldPins(): void {
  held.clear();
}

export type LibraryPins = {
  /** Whether pins can be kept: only once the gateway is known. */
  available: boolean;
  /**
   * Where the file is among the pins, 0 for the newest, or undefined when it isn't pinned; with
   * `also`, the keys of a document's other formats, wherever any of them is.
   */
  rankOf: (key: string, also?: readonly string[]) => number | undefined;
  /** Pin the file now under `key`, or unpin it and each of `also`. */
  toggle: (key: string, also?: readonly string[]) => void;
  /** Drop pins whose files are gone, without a word. */
  drop: (keys: readonly string[]) => void;
};

/** One bot's pins on the gateway connected now. With no gateway known, none, and none kept. */
export function useLibraryPins(
  connection: { gatewayId: string | null; gatewayUrl: string | null },
  botId: string,
  taskKey: string,
): LibraryPins {
  const { scope, fallback } = pinScopes(connection);
  const pins = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (scope === null ? NONE : readPins(scope, fallback, botId)),
  );
  const keysOf = useCallback(
    (key: string, also: readonly string[] = []): PinKeys => [
      ...matchingKeys(key, taskKey),
      ...also.filter((each) => each !== key),
    ],
    [taskKey],
  );
  const rankOf = useCallback(
    (key: string, also?: readonly string[]) => pinRank(pins, keysOf(key, also)),
    [pins, keysOf],
  );
  const toggle = useCallback(
    (key: string, also?: readonly string[]) => {
      if (scope !== null) togglePin(scope, fallback, botId, keysOf(key, also), Date.now());
    },
    [scope, fallback, botId, keysOf],
  );
  const drop = useCallback(
    (keys: readonly string[]) => {
      if (scope !== null)
        dropPins(
          scope,
          fallback,
          botId,
          keys.flatMap((key) => matchingKeys(key, taskKey)),
        );
    },
    [scope, fallback, botId, taskKey],
  );
  return { available: scope !== null, rankOf, toggle, drop };
}
