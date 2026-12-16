// The appearance chosen on this device: light, dark or the system's, the theme for each, your
// messages' fill, and the themes made or imported here. One store for the whole window, so every
// screen repaints at once. Kept in this device's preferences: `clawtrate.theme` (the mode),
// `clawtrate.bubbles`, `clawtrate.themes` (the theme for each appearance), `clawtrate.saved-themes`
// (theme-file.ts says what a record holds) and `clawtrate.paint`, the painted colours, which the
// page's first script applies before anything is drawn.
//
// Importing this module does nothing: the store reads the address bar and storage the first time
// it is asked for its state, and paints and listens only once `start` is called.

import { useSyncExternalStore } from "react";
import { paletteFrom, type Mode, type Palette } from "./colour.ts";
import { themeTokens, type Bubbles } from "./paint.ts";
import {
  cleanName,
  colourOf,
  newThemeId,
  NAME_LIMIT,
  readSavedThemes,
  readThemeFile,
  savedRecord,
  THEME_FILE_LINES,
} from "./theme-file.ts";
import { DEFAULT_THEME_ID, THEMES, type Theme } from "./themes.ts";

export type ModeChoice = Mode | "system";

export type Appearance = {
  mode: ModeChoice;
  /** The theme shown in light, and in dark. */
  light: string;
  dark: string;
  bubbles: Bubbles;
  /** Themes made or imported on this device, newest first. */
  saved: readonly Theme[];
};

/** The six colours a person sets for one appearance; the rest are worked out from them. */
export type ThemeColours = {
  background: string;
  sidebar: string;
  accent: string;
  messages: string;
  text: string;
  secondary: string;
};

/** A theme that isn't kept yet: a name and the six colours of each appearance. */
export type ThemeDraft = { name: string; light: ThemeColours; dark: ThemeColours };

/** What was in use: the mode, and the theme for each appearance. */
export type InUse = Pick<Appearance, "mode" | "light" | "dark">;

/** A theme picked in the gallery, or a mode chosen, with what was in use before it. */
export type ThemePick = { kind: "theme" | "mode"; before: InUse };

/** Each mode as the switch names it. */
const MODE_WORDS: Record<ModeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

/** The most picks Undo can step back through. */
const PICK_LIMIT = 24;

/** What Undo needs to take a theme away again, or bring one back. */
export type KeptTheme = {
  theme: Theme;
  /** Where it stood among the saved themes. */
  at: number;
  /** What was in use before. */
  before: InUse;
};

export const NAME_LINE = `Name your theme using 1–${NAME_LIMIT} characters.`;

/** The default theme's background in each appearance, as tokens.css gives it. */
export const DEFAULT_BACKGROUND: Record<Mode, string> = { dark: "#101112", light: "#ffffff" };

/** A value the first script may paint: a colour in the form this code writes, nothing else. */
export const PAINT_COLOUR = /^(?:#[0-9a-f]{6}(?:[0-9a-f]{2})?|transparent)$/;
/** A shadow as paint.ts writes one: lengths and colours of that same form. */
const PAINT_SHADOW =
  /^(?:inset )?\d+(?:px)?(?: \d+(?:px)?){2,3} #[0-9a-f]{6,8}(?:, (?:inset )?\d+(?:px)?(?: \d+(?:px)?){2,3} #[0-9a-f]{6,8})*$/;
const paintable = (value: string) => PAINT_COLOUR.test(value) || PAINT_SHADOW.test(value);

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
const SIDES = ["light", "dark"] as const;
const COLOUR_NAMES = ["background", "sidebar", "accent", "messages", "text", "secondary"] as const;

const builtIn = (id: string) => THEMES.find((theme) => theme.id === id);

/** A draft's palettes, each colour checked here whoever made the draft; or the line that says why not. */
function draftPalettes(
  draft: ThemeDraft,
): { ok: true; name: string; light: Palette; dark: Palette } | { ok: false; line: string } {
  const name = cleanName(draft?.name);
  if (!name) return { ok: false, line: NAME_LINE };
  const palettes: Partial<Record<Mode, Palette>> = {};
  for (const side of SIDES) {
    const given = draft[side] as Partial<Record<string, unknown>> | undefined;
    const colours: Partial<Record<(typeof COLOUR_NAMES)[number], string>> = {};
    for (const key of COLOUR_NAMES) {
      const colour = colourOf(given?.[key]);
      if (!colour) return { ok: false, line: `${key} isn't a color.` };
      colours[key] = colour;
    }
    palettes[side] = paletteFrom(side, {
      canvas: colours.background!,
      sidebar: colours.sidebar!,
      accent: colours.accent!,
      message: colours.messages!,
      text: colours.text!,
      second: colours.secondary!,
    });
  }
  return { ok: true, name, light: palettes.light!, dark: palettes.dark! };
}

/** A palette as its six colours, for the editor's fields. */
export function coloursOf(palette: Palette): ThemeColours {
  return {
    background: palette.canvas,
    sidebar: palette.sidebar,
    accent: palette.accent,
    messages: palette.message,
    text: palette.text,
    secondary: palette.second,
  };
}

export function createAppearanceStore(host: AppearanceHost) {
  let state: Appearance | null = null;
  const listeners = new Set<() => void>();
  const backgroundListeners = new Set<(color: string) => void>();
  let painted: string[] = [];
  /** The background last given to the background listeners. */
  let given: string | null = null;
  let stopSystem: (() => void) | null = null;
  /** A theme painted over the one in use while it is made; nothing of it is kept. */
  let preview: { theme: Theme; side: Mode } | null = null;
  /**
   * The picks made in this window, oldest first, each undone in turn. Anything else that changes
   * what is in use or the saved themes (a theme kept, edited, imported or removed) clears them:
   * Undo then belongs to what did that.
   */
  let picks: readonly ThemePick[] = [];

  const find = (at: Appearance, id: string) =>
    at.saved.find((theme) => theme.id === id) ?? builtIn(id);

  function read(): Appearance {
    if (state) return state;
    const query = new URLSearchParams(host.search());
    const mode = query.get("theme") ?? host.read("theme");
    const bubbles = query.get("bubbles") ?? host.read("bubbles");
    const saved = readSavedThemes(host.read("saved-themes"));
    const chosen = { light: DEFAULT_THEME_ID, dark: DEFAULT_THEME_ID };
    try {
      const parsed: unknown = JSON.parse(host.read("themes") ?? "null");
      if (parsed && typeof parsed === "object") {
        for (const side of SIDES) {
          const id = (parsed as Record<string, unknown>)[side];
          // A theme this device doesn't have (a newer app's, one left out as unreadable, a
          // mistake) falls back to the default.
          if (typeof id === "string" && (builtIn(id) || saved.some((theme) => theme.id === id)))
            chosen[side] = id;
        }
      }
    } catch {
      // Unreadable: the default.
    }
    state = {
      mode: MODES.includes(mode as ModeChoice) ? (mode as ModeChoice) : "dark",
      ...chosen,
      bubbles: bubbles === "neutral" ? "neutral" : "accent",
      saved,
    };
    return state;
  }

  const shownMode = (at: Appearance = read()): Mode =>
    at.mode === "system" ? (host.systemLight() ? "light" : "dark") : at.mode;

  const themeOf = (at: Appearance, side: Mode): Theme =>
    find(at, at[side]) ?? builtIn(DEFAULT_THEME_ID)!;

  /** The colours painted over the stylesheet for one appearance; none for the default theme. */
  function tokensFor(at: Appearance, side: Mode, theme = themeOf(at, side)) {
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
    const side = preview?.side ?? shownMode(at);
    const theme = preview?.theme ?? themeOf(at, side);
    // Only what paint.ts wrote, in its own forms, ever reaches a custom property.
    const tokens = Object.fromEntries(
      Object.entries(tokensFor(at, side, theme)).filter(([, value]) => paintable(value)),
    );
    for (const name of painted) if (!(name in tokens)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    painted = Object.keys(tokens);
    root.dataset.theme = preview ? side : at.mode;
    root.dataset.palette = preview ? "preview" : theme.id;
    if (at.bubbles === "neutral") root.dataset.bubbles = "neutral";
    else delete root.dataset.bubbles;
    // A preview is not what the window opens on.
    if (preview) return;
    const color = background();
    if (color === given) return;
    given = color;
    for (const listener of backgroundListeners) listener(color);
  }

  /** The colours the first script paints: plain colours only, shadows come with the app. */
  const firstFrame = (tokens: Record<string, string>) =>
    Object.fromEntries(Object.entries(tokens).filter(([, value]) => PAINT_COLOUR.test(value)));

  function save() {
    const at = read();
    host.write("theme", at.mode);
    host.write("bubbles", at.bubbles === "accent" ? null : at.bubbles);
    const both = at.light === DEFAULT_THEME_ID && at.dark === DEFAULT_THEME_ID;
    host.write("themes", both ? null : JSON.stringify({ light: at.light, dark: at.dark }));
    host.write("saved-themes", at.saved.length ? JSON.stringify(at.saved.map(savedRecord)) : null);
    // Both appearances: the first script picks one before it knows what the system shows.
    const light = firstFrame(tokensFor(at, "light"));
    const dark = firstFrame(tokensFor(at, "dark"));
    const plain = !Object.keys(light).length && !Object.keys(dark).length;
    host.write("paint", plain ? null : JSON.stringify({ light, dark }));
  }

  /** `next` written and painted. `pick` keeps what was in use for Undo; `undo` leaves the picks. */
  function change(next: Appearance, how?: { pick: ThemePick["kind"] } | { undo: true }) {
    const was = read();
    if (
      next.mode === was.mode &&
      next.light === was.light &&
      next.dark === was.dark &&
      next.bubbles === was.bubbles &&
      next.saved === was.saved
    )
      return;
    const used =
      next.mode !== was.mode ||
      next.light !== was.light ||
      next.dark !== was.dark ||
      next.saved !== was.saved;
    if (how && "pick" in how)
      picks = [
        ...picks.slice(1 - PICK_LIMIT),
        { kind: how.pick, before: { mode: was.mode, light: was.light, dark: was.dark } },
      ];
    else if (used && !how) picks = [];
    state = next;
    preview = null;
    save();
    paint();
    for (const listener of listeners) listener();
  }

  /** `stem`, or with a number after it when another theme already has that name. */
  function uniqueName(stem: string, ignore?: string) {
    const at = read();
    const taken = (name: string) =>
      [...at.saved, ...THEMES].some(
        (theme) => theme.id !== ignore && theme.name.toLowerCase() === name.toLowerCase(),
      );
    let name = stem;
    for (let n = 2; taken(name); n += 1)
      name = `${[...stem]
        .slice(0, NAME_LIMIT - 1 - String(n).length)
        .join("")
        .trim()} ${n}`;
    return name;
  }

  /**
   * Keep `theme` among the saved ones (a new one first, an edited one where it was) and use it for
   * both appearances. `show` shows that appearance unless System is chosen.
   */
  function saveTheme(theme: Omit<Theme, "saved">, show?: Mode): KeptTheme {
    // Whoever calls this, what is kept is colours read here and written out as `#rrggbb`.
    const checked = (palette: Palette): Palette => {
      const out = {} as Palette;
      for (const role of Object.keys(palette) as Array<keyof Palette>) {
        const colour = colourOf(palette[role]);
        if (!colour) throw new Error(`${role} isn't a color.`);
        out[role] = colour;
      }
      return out;
    };
    const light = checked(theme.light);
    const dark = checked(theme.dark);
    const at = read();
    const editing = at.saved.findIndex((each) => each.id === theme.id);
    // Made by the theme designer: as the caller says, else as the theme saved over was.
    const designed = theme.designed ?? (editing >= 0 ? at.saved[editing]!.designed : undefined);
    const kept: Theme = {
      id: editing >= 0 ? theme.id : newThemeId(),
      name: uniqueName(cleanName(theme.name) || "Untitled", editing >= 0 ? theme.id : undefined),
      light,
      dark,
      saved: true,
      ...(designed ? { designed } : {}),
    };
    const saved =
      editing >= 0 ? at.saved.map((each, i) => (i === editing ? kept : each)) : [kept, ...at.saved];
    change({
      ...at,
      saved,
      light: kept.id,
      dark: kept.id,
      mode: show && at.mode !== "system" ? show : at.mode,
    });
    return {
      theme: kept,
      at: editing >= 0 ? editing : 0,
      before: { mode: at.mode, light: at.light, dark: at.dark },
    };
  }

  /** Take a saved theme away; what used it goes back to the default. Undo with `restore`. */
  function deleteTheme(id: string): KeptTheme | null {
    const at = read();
    const index = at.saved.findIndex((theme) => theme.id === id);
    if (index < 0) return null;
    const theme = at.saved[index]!;
    change({
      ...at,
      saved: at.saved.filter((each) => each.id !== id),
      light: at.light === id ? DEFAULT_THEME_ID : at.light,
      dark: at.dark === id ? DEFAULT_THEME_ID : at.dark,
    });
    return { theme, at: index, before: { mode: at.mode, light: at.light, dark: at.dark } };
  }

  return {
    get: read,
    /** The appearance on screen now: the mode, or what the system shows for "system". */
    shownMode: () => shownMode(),
    /** The theme on screen now. */
    shownTheme: () => themeOf(read(), shownMode()),
    /** Every theme, the saved ones first. */
    catalog: () => [...read().saved, ...THEMES],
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
    /** A mode chosen: Undo puts back what was in use before. */
    chooseMode(mode: ModeChoice) {
      change({ ...read(), mode }, { pick: "mode" });
    },
    chooseBubbles(bubbles: Bubbles) {
      change({ ...read(), bubbles });
    },
    /**
     * Use `id` for both appearances. Light or dark stays as it is; with "system" both follow the
     * system. `side` uses it for that one appearance only and shows it.
     */
    chooseTheme(id: string, side?: Mode) {
      const at = read();
      if (!find(at, id)) return;
      if (side)
        change(
          { ...at, [side]: id, mode: at.mode === "system" ? "system" : side },
          { pick: "theme" },
        );
      else change({ ...at, light: id, dark: id }, { pick: "theme" });
    },
    /** The picks Undo can step back through, oldest first. */
    picks: () => picks,
    /**
     * What undoing the last pick brings back, in words already on screen: the mode it returns to,
     * or the name of the theme shown then. Undefined with no pick.
     */
    backTo(): string | undefined {
      const last = picks.at(-1);
      if (!last) return undefined;
      if (last.kind === "mode") return MODE_WORDS[last.before.mode];
      const side: Mode =
        last.before.mode === "system" ? (host.systemLight() ? "light" : "dark") : last.before.mode;
      return (find(read(), last.before[side]) ?? builtIn(DEFAULT_THEME_ID)!).name;
    },
    /** The last pick undone: what was in use before it, in one write. */
    undoPick() {
      const last = picks.at(-1);
      if (!last) return;
      picks = picks.slice(0, -1);
      const at = read();
      const known = (id: string) => (find(at, id) ? id : DEFAULT_THEME_ID);
      const back = {
        mode: last.before.mode,
        light: known(last.before.light),
        dark: known(last.before.dark),
      };
      // Nothing to change on screen still takes the step off.
      if (back.mode === at.mode && back.light === at.light && back.dark === at.dark)
        for (const listener of listeners) listener();
      else change({ ...at, ...back }, { undo: true });
    },
    /** What was in use put back, in one write: a refinement's Undo. */
    putBack(before: InUse) {
      const at = read();
      const known = (id: string) => (find(at, id) ? id : DEFAULT_THEME_ID);
      change({ ...at, mode: before.mode, light: known(before.light), dark: known(before.dark) });
    },
    uniqueName,
    saveTheme,
    /** A copy of a theme, saved and used: "NAME copy". */
    duplicateTheme(id: string): Theme | null {
      const theme = find(read(), id);
      if (!theme) return null;
      const stem = `${[...theme.name]
        .slice(0, NAME_LIMIT - 5)
        .join("")
        .trim()} copy`;
      return saveTheme({ id: "", name: uniqueName(stem), light: theme.light, dark: theme.dark })
        .theme;
    },
    deleteTheme,
    /** Undo for a delete: the theme back where it stood, and back in use where it was. */
    restoreTheme(undo: KeptTheme) {
      const at = read();
      if (at.saved.some((theme) => theme.id === undo.theme.id)) return;
      const saved = [...at.saved];
      saved.splice(Math.min(undo.at, saved.length), 0, undo.theme);
      const back = (side: Mode) =>
        undo.before[side] === undo.theme.id && at[side] === DEFAULT_THEME_ID
          ? undo.theme.id
          : at[side];
      change({ ...at, saved, light: back("light"), dark: back("dark") });
    },
    /**
     * Paint `theme` over the one in use, in `side`, keeping nothing; null puts the one in use back.
     * Its colours are palettes this code made (the editor's, from checked fields).
     */
    previewTheme(theme: Theme | null, side?: Mode) {
      preview = theme ? { theme, side: side ?? shownMode() } : null;
      paint();
    },
    /** A draft painted over the one in use; null puts it back. Every colour is checked here. */
    previewDraft(draft: ThemeDraft | null, side?: Mode) {
      if (!draft) {
        preview = null;
        paint();
        return { ok: true as const };
      }
      const checked = draftPalettes(draft);
      if (!checked.ok) return checked;
      preview = {
        theme: { id: "preview", name: checked.name, light: checked.light, dark: checked.dark },
        side: side ?? shownMode(),
      };
      paint();
      return { ok: true as const };
    },
    /** A draft kept as a new saved theme and used; Undo with `undoKeep`. Every colour is checked here. */
    keepDraft(draft: ThemeDraft, side?: Mode, made?: { designed: true }) {
      const checked = draftPalettes(draft);
      if (!checked.ok) return checked;
      const kept = saveTheme(
        { id: "", name: checked.name, light: checked.light, dark: checked.dark, ...made },
        side,
      );
      return { ok: true as const, theme: kept.theme, undo: kept };
    },
    /** Undo for a keep or a save of a new theme: the theme goes, and what was in use comes back. */
    undoKeep(undo: KeptTheme) {
      const at = read();
      const known = (id: string) => id === undo.theme.id || find(at, id);
      change({
        ...at,
        saved: at.saved.filter((theme) => theme.id !== undo.theme.id),
        mode: undo.before.mode,
        light:
          known(undo.before.light) && undo.before.light !== undo.theme.id
            ? undo.before.light
            : DEFAULT_THEME_ID,
        dark:
          known(undo.before.dark) && undo.before.dark !== undo.theme.id
            ? undo.before.dark
            : DEFAULT_THEME_ID,
      });
    },
    /** A theme file's text, imported as a new theme and used; or the line that says why not. */
    importTheme(
      text: string,
    ): { ok: true; theme: Theme; line: string } | { ok: false; line: string } {
      const file = readThemeFile(text);
      if (!file.ok) return file;
      const { theme } = saveTheme({ id: "", name: file.name, light: file.light, dark: file.dark });
      return { ok: true, theme, line: THEME_FILE_LINES.imported(theme.name, file.extras) };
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
