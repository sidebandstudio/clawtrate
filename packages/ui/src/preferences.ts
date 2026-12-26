// Per-viewer conveniences kept in localStorage. Every access is guarded: storage
// can be missing or throw (private windows, blocked site data), and the app must
// work without it.

import { useCallback, useSyncExternalStore } from "react";
import { appearanceStore, useAppearance } from "./appearance/store.ts";

export function readPreference(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(`clawtrate.${key}`) ?? null;
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(`clawtrate.${key}`);
    else globalThis.localStorage?.setItem(`clawtrate.${key}`, value);
  } catch {
    // Not persisted; the in-memory value still applies.
  }
}

export const THEME_CHOICES = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "Match the system"],
] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number][0];

/**
 * The mode: dark until the viewer picks one, `?theme=` overriding it. It lives in the appearance
 * store with the themes, so every place that shows or changes it agrees.
 */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const { mode } = useAppearance();
  return [mode, appearanceStore().chooseMode];
}

export const BUBBLE_CHOICES = [
  ["accent", "Accent"],
  ["neutral", "Neutral"],
] as const;
export type BubbleChoice = (typeof BUBBLE_CHOICES)[number][0];

/** A device switch as a server draws it: off, its default, with nothing stored read. */
const offOnServer = (): boolean => false;

/**
 * A device switch's hook, its value and its write outside a view, which says whether this device
 * kept it, and a way to hear it change in the same change, before anything draws.
 */
type DeviceSwitch = (() => [boolean, (shown: boolean) => void]) & {
  get(): boolean;
  set(shown: boolean): boolean;
  onChange(heard: (shown: boolean) => void): () => void;
};

/**
 * A switch kept on this device (conversation.md, 7.11), off by default, stored as
 * `clawtrate.<key>` = "show"; `?<key>=show` overrides the stored choice. One value
 * for the whole window, so Settings, the conversation and the Computer tab change together.
 */
function deviceSwitch(key: string): DeviceSwitch {
  const listeners = new Set<() => void>();
  const changes = new Set<(shown: boolean) => void>();
  let value: boolean | null = null;
  const read = (): boolean => {
    if (value === null) {
      const fromUrl = new URLSearchParams(globalThis.location?.search ?? "").get(key);
      value = (fromUrl ?? readPreference(key)) === "show";
    }
    return value;
  };
  const set = (next: boolean): boolean => {
    const was = read();
    const kept = next ? "show" : null;
    writePreference(key, kept);
    value = next;
    if (was !== next) for (const heard of changes) heard(next);
    for (const listener of listeners) listener();
    return readPreference(key) === kept;
  };
  function useDeviceSwitch(): [boolean, (shown: boolean) => void] {
    const shown = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      read,
      offOnServer,
    );
    const choose = useCallback((next: boolean) => void set(next), []);
    return [shown, choose];
  }
  return Object.assign(useDeviceSwitch, {
    get: read,
    set,
    onChange(heard: (shown: boolean) => void) {
      changes.add(heard);
      return () => {
        changes.delete(heard);
      };
    },
  });
}

/**
 * "Show commands": the action cards in the conversation, command lines and the
 * Raw view. `?commands=show` overrides the stored choice.
 */
export const useShowCommands = deviceSwitch("commands");

/**
 * "Show thinking": the "Thought" lines in the conversation and the thinking under
 * the status line. `?thinking=show` overrides the stored choice.
 */
export const useShowThinking = deviceSwitch("thinking");

/** A set of ids kept as a JSON array in a preference. */
export function readIdSet(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(readPreference(key) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

export function writeIdSet(key: string, ids: Set<string>): void {
  writePreference(key, JSON.stringify([...ids]));
}
