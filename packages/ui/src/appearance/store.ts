// The appearance chosen on this device: light, dark or the system's, the theme for each, and your
// messages' fill. One store for the whole window, so every screen repaints at once. Kept in this
// device's preferences: `clawtrate.theme` (the mode), `clawtrate.bubbles`, `clawtrate.themes` (the
// theme for each appearance) and `clawtrate.paint`, the painted colours, which the page's first
// script applies before anything is drawn.
//
// Importing this module does nothing: the store reads the address bar and storage the first time
// it is asked for its state, and paints and listens only once `start` is called.

import { useSyncExternalStore } from "react";
import type { Mode } from "./colour.ts";
import { themeTokens, type Bubbles } from "./paint.ts";
import { DEFAULT_THEME_ID, themeById, type Theme } from "./themes.ts";

export type ModeChoice = Mode | "system";

export type Appearance = {
  mode: ModeChoice;
  /** The theme shown in light, and in dark. */
  light: string;
  dark: string;
  bubbles: Bubbles;
};

/** The default theme's background in each appearance, as tokens.css gives it. */
export const DEFAULT_BACKGROUND: Record<Mode, string> = { dark: "#101112", light: "#ffffff" };

/** The page and device the store works on; a test passes its own. */
export type AppearanceHost = {
  read(key: string): string | null;
  write(key: string, value: string | null): void;
  /** The address bar's query, read once. */
  search(): string;
  systemLight(): boolean;
  onSystemChange(listener: () => void): () => void;
  root(): {
    dataset: Record<string, string | undefined>;
    style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  } | null;
};

const MODES: readonly ModeChoice[] = ["dark", "light", "system"];

function storedThemes(raw: string | null): Pick<Appearance, "light" | "dark"> {
  const chosen = { light: DEFAULT_THEME_ID, dark: DEFAULT_THEME_ID };
  try {
    const parsed: unknown = JSON.parse(raw ?? "null");
    if (parsed && typeof parsed === "object") {
      for (const side of ["light", "dark"] as const) {
        const id = (parsed as Record<string, unknown>)[side];
        // A theme this version doesn't have (a newer app's, or a mistake) falls back to the default.
        if (typeof id === "string" && themeById(id)) chosen[side] = id;
      }
    }
  } catch {
    // Unreadable: the default.
  }
  return chosen;
}

export function createAppearanceStore(host: AppearanceHost) {
  let state: Appearance | null = null;
  const listeners = new Set<() => void>();
  const backgroundListeners = new Set<(color: string) => void>();
  let painted: string[] = [];
  /** The background last given to the background listeners. */
  let given: string | null = null;
  let stopSystem: (() => void) | null = null;

  function read(): Appearance {
    if (state) return state;
    const query = new URLSearchParams(host.search());
    const mode = query.get("theme") ?? host.read("theme");
    const bubbles = query.get("bubbles") ?? host.read("bubbles");
    state = {
      mode: MODES.includes(mode as ModeChoice) ? (mode as ModeChoice) : "dark",
      ...storedThemes(host.read("themes")),
      bubbles: bubbles === "neutral" ? "neutral" : "accent",
    };
    return state;
  }

  const shownMode = (at: Appearance = read()): Mode =>
    at.mode === "system" ? (host.systemLight() ? "light" : "dark") : at.mode;

  const themeOf = (at: Appearance, side: Mode): Theme =>
    themeById(at[side]) ?? themeById(DEFAULT_THEME_ID)!;

  /** The colours painted over the stylesheet for one appearance; none for the default theme. */
  function tokensFor(at: Appearance, side: Mode): Record<string, string> {
    const theme = themeOf(at, side);
    return theme.id === DEFAULT_THEME_ID ? {} : themeTokens(theme[side], side, at.bubbles);
  }

  function background(): string {
    const at = read();
    const side = shownMode(at);
    return tokensFor(at, side)["--bg"] ?? DEFAULT_BACKGROUND[side];
  }

  function paint() {
    const root = host.root();
    if (!root) return;
    const at = read();
    const side = shownMode(at);
    const tokens = tokensFor(at, side);
    for (const name of painted) if (!(name in tokens)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    painted = Object.keys(tokens);
    root.dataset.theme = at.mode;
    root.dataset.palette = themeOf(at, side).id;
    if (at.bubbles === "neutral") root.dataset.bubbles = "neutral";
    else delete root.dataset.bubbles;
    const color = background();
    if (color === given) return;
    given = color;
    for (const listener of backgroundListeners) listener(color);
  }

  function save() {
    const at = read();
    host.write("theme", at.mode);
    host.write("bubbles", at.bubbles === "accent" ? null : at.bubbles);
    const both = at.light === DEFAULT_THEME_ID && at.dark === DEFAULT_THEME_ID;
    host.write("themes", both ? null : JSON.stringify({ light: at.light, dark: at.dark }));
    // Both appearances: the first script picks one before it knows what the system shows.
    const light = tokensFor(at, "light");
    const dark = tokensFor(at, "dark");
    const plain = !Object.keys(light).length && !Object.keys(dark).length;
    host.write("paint", plain ? null : JSON.stringify({ light, dark }));
  }

  function change(next: Appearance) {
    const was = read();
    if (
      next.mode === was.mode &&
      next.light === was.light &&
      next.dark === was.dark &&
      next.bubbles === was.bubbles
    )
      return;
    state = next;
    save();
    paint();
    for (const listener of listeners) listener();
  }

  return {
    get: read,
    /** The appearance on screen now: the mode, or what the system shows for "system". */
    shownMode: () => shownMode(),
    /** The theme on screen now. */
    shownTheme: () => themeOf(read(), shownMode()),
    background,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Called with the window's background now, and each time it changes. */
    onBackground(listener: (color: string) => void) {
      backgroundListeners.add(listener);
      given = background();
      listener(given);
      return () => void backgroundListeners.delete(listener);
    },
    /** Paint the page, and follow the system while "system" is chosen. Once; later calls do nothing. */
    start() {
      if (stopSystem) return;
      paint();
      stopSystem = host.onSystemChange(() => {
        if (read().mode !== "system") return;
        // A new object, so what reads the store sees the change.
        state = { ...read() };
        paint();
        for (const listener of listeners) listener();
      });
    },
    chooseMode(mode: ModeChoice) {
      change({ ...read(), mode });
    },
    chooseBubbles(bubbles: Bubbles) {
      change({ ...read(), bubbles });
    },
    /**
     * Use `id` for both appearances. Light or dark stays as it is; with "system" both follow the
     * system. `side` uses it for that one appearance only and shows it.
     */
    chooseTheme(id: string, side?: Mode) {
      if (!themeById(id)) return;
      const at = read();
      if (side) change({ ...at, [side]: id, mode: at.mode === "system" ? "system" : side });
      else change({ ...at, light: id, dark: id });
    },
  };
}

export type AppearanceStore = ReturnType<typeof createAppearanceStore>;

/** The window's own page and storage. Every access is guarded: storage can be missing or throw. */
function windowHost(): AppearanceHost {
  const media = () => globalThis.matchMedia?.("(prefers-color-scheme: light)");
  return {
    read(key) {
      try {
        return globalThis.localStorage?.getItem(`clawtrate.${key}`) ?? null;
      } catch {
        return null;
      }
    },
    write(key, value) {
      try {
        if (value === null) globalThis.localStorage?.removeItem(`clawtrate.${key}`);
        else globalThis.localStorage?.setItem(`clawtrate.${key}`, value);
      } catch {
        // Not kept; the choice still applies until the window closes.
      }
    },
    search: () => globalThis.location?.search ?? "",
    systemLight: () => media()?.matches === true,
    onSystemChange(listener) {
      const query = media();
      query?.addEventListener("change", listener);
      return () => query?.removeEventListener("change", listener);
    },
    root: () => (typeof document === "undefined" ? null : document.documentElement),
  };
}

let shared: AppearanceStore | null = null;

/** The window's store, made the first time it is asked for. */
export function appearanceStore(): AppearanceStore {
  shared ??= createAppearanceStore(windowHost());
  return shared;
}

/** The appearance, kept current. */
export function useAppearance(): Appearance {
  const store = appearanceStore();
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
