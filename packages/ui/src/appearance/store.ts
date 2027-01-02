// The appearance chosen on this device: light, dark or the system's, the theme for each, your
// messages' fill, and the themes made or imported here. One store for the whole window, so every
// screen repaints at once. Kept in this device's preferences: `clawtrate.theme` (the mode),
// `clawtrate.bubbles`, `clawtrate.themes` (the theme for each appearance), `clawtrate.saved-themes`
// (theme-file.ts says what a record holds), `clawtrate.paint`, the painted colours, which the
// page's first script applies before anything is drawn, and `clawtrate.appearance-stamp`, which
// marks each change so another window on this device follows it.
//
// Every change is read back once it is written. One that storage did not keep still applies in
// this window for as long as it is open, and the caller says so with `SESSION_LINE`; the next
// change that storage keeps writes the window's whole state, so everything is kept from then on.
//
// Importing this module does nothing: the store reads the address bar and storage the first time
// it is asked for its state, and paints and listens only once `start` is called.

import { useSyncExternalStore } from "react";
import { contrastOf, paletteFrom, type Mode, type Palette } from "./colour.ts";
import {
  disabledLabel,
  over,
  primaryHover,
  themeColors,
  readOverrides,
  type ThemePalette,
  type TokenName,
} from "./theme-overrides.ts";
import type { Bubbles } from "./paint.ts";
import { CODE_BORROWS } from "./paint-tokens.ts";
import {
  FILE_COLOURS,
  cleanName,
  colourOf,
  deletedOverrides,
  listed,
  newThemeId,
  NAME_LIMIT,
  readSavedThemes,
  readThemeFile,
  savedRecord,
  savedPictureIds,
  savedThemesText,
  settingsBackup,
  THEME_FILE_LINES,
} from "./theme-file.ts";
import { collectPictures } from "./wallpaper-storage.ts";
import type { ArtContrast } from "./art-contrast.ts";
import { SELECTION_CHANGED } from "./designer/host.ts";
import { landscape } from "./landscape.ts";
import {
  DEFAULT_LOOK,
  LOOK_FIELDS,
  themeSettings,
  type Alive,
  type Layout,
  type Look,
  type ThemeSettings,
} from "./theme-settings.ts";
import { styleLayout } from "./layout.ts";
import { DEFAULT_THEME_ID, THEMES, type Theme } from "./themes.ts";
import { checkScene, hasScene, ownPicture } from "./scene.ts";

export type ModeChoice = Mode | "system";

export type Appearance = {
  mode: ModeChoice;
  /** The theme shown in light, and in dark. */
  light: string;
  dark: string;
  /** Effective for the current side. Only an explicit switch choice follows every theme. */
  extended: boolean;
  extendedChoice: boolean | null;
  bubbles: Bubbles;
  sidebarPictures: "small" | "medium" | "large";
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

type Selection = InUse & Pick<Appearance, "extendedChoice">;
/** An adjustment, unlike a gallery pick, changes the saved record as well as the selection. */
type PickChange = (
  | { kind: "theme" | "mode" | "extended" }
  | { kind: "adjust"; theme: Theme; previous: Theme | undefined }
) & { set: Partial<Selection> };
export type ThemePick = PickChange & { id: number; before: Selection };

const selection = ({ mode, light, dark, extendedChoice }: Selection): Selection => ({
  mode,
  light,
  dark,
  extendedChoice,
});

/** The most picks Undo can step back through. */
const PICK_LIMIT = 24;

/** Unset, the switch is on only for a theme with a picture of its own, never the default. */
const extendedFor = (choice: boolean | null, theme: Theme | undefined) =>
  choice ?? (!!theme && theme.id !== DEFAULT_THEME_ID && ownPicture(theme));

/** Limit new saves only. Earlier builds or simultaneous changes in two windows can leave more. */
const SAVED_LIMIT = 200;

type Refusal = { refused: string };

function atCapacity(
  at: Appearance,
  name: string,
  action: "save" | "bring back",
): Refusal | undefined {
  if (at.saved.length < SAVED_LIMIT) return;
  return {
    refused: `Couldn't ${action} ${name}: you already have ${SAVED_LIMIT} themes, the most Clawtrate keeps. Delete one, then try again.`,
  };
}

/** What Undo needs to take a theme away again, or bring one back. */
export type KeptTheme = {
  unreadable?: ReturnType<typeof deletedOverrides>;
  theme: Theme;
  /** Where it stood among the saved themes. */
  at: number;
  /** What was in use before. */
  before: InUse;
  /** Setting a picture can turn on Extended as part of that same action. */
  enabledExtended?: true;
  /** False when storage didn't keep it: it lasts for this session, in this window. */
  kept: boolean;
};

export const NAME_LINE = `Name your theme using 1–${NAME_LIMIT} characters.`;

/** What a person is told when a change applies in this window but could not be kept. */
export const SESSION_LINE = "Changes last for this session. Export a theme to keep a copy.";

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
  checkScene?(theme: Theme, mode: Mode): string | undefined;
  read(key: string): string | null;
  /** May throw, or keep something else: the store reads each write back. */
  write(key: string, value: string | null): void;
  /** Called with the key (without `clawtrate.`) another window changed; null when all went. */
  onStored?(listener: (key: string | null) => void): () => void;
  /** The address bar's query, read once. */
  search(): string;
  systemLight(): boolean;
  onSystemChange(listener: () => void): () => void;
  /** Whether the person asked for less motion; with no answer, nothing fades. */
  stillMotion?(): boolean;
  root(): {
    dataset: Record<string, string | undefined>;
    style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
    /** Where the root's class for a switch goes; with none, nothing fades. */
    classList?: { add(name: string): void; remove(name: string): void };
  } | null;
};

/** The root's class while a switch fades the colours it paints, and for how long. */
export const SWITCHING_CLASS = "ts-switching";
export const SWITCHING_MS = 245;

/** A chosen row's fill with less contrast than this on a menu can't be seen. Built-in themes have
 *  more. */
const SEEN_FILL = 1.1;

const MODES: readonly ModeChoice[] = ["dark", "light", "system"];
const SIDES = ["light", "dark"] as const;
const COLOUR_NAMES = ["background", "sidebar", "accent", "messages", "text", "secondary"] as const;

const builtIn = (id: string) => THEMES.find((theme) => theme.id === id);

/** A copy's name, as Duplicate gives one: "NAME copy", within the name limit. */
export const copyStem = (name: string) =>
  `${[...name]
    .slice(0, NAME_LIMIT - 5)
    .join("")
    .trim()} copy`;

/** The key that marks each change. Written last, so another window reads a whole change. */
const STAMP_KEY = "appearance-stamp";

/**
 * A change's mark: `n` a count that only goes up (the time, or one past the highest seen), and the
 * window that made it, so two windows never make the same one. Made here, never from a file.
 */
type Stamp = { n: number; w: string };

/**
 * A stamp as written: with `p`, the newest change the writing window had then (made or followed),
 * so another window can tell which of its own saves the writer had seen.
 */
type Written = Stamp & { p: Stamp | null };

const WINDOW_ID = /^[0-9a-f]{16}$/;

/** `n` and `w` as a stamp, each checked; or null. */
function stampOf(value: unknown): Stamp | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { n, w } = value as Record<string, unknown>;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return null;
  if (typeof w !== "string" || !WINDOW_ID.test(w)) return null;
  return { n, w };
}

/**
 * A stamp read back from storage, which is checked like anything else read there; or null. One
 * without a readable `p` (as an earlier version wrote) says nothing of what its writer had seen.
 */
function readStamp(raw: string | null): Written | null {
  if (raw === null || raw.length > 160) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const mark = stampOf(parsed);
  if (!mark) return null;
  return { ...mark, p: stampOf((parsed as Record<string, unknown>).p) };
}

const sameStamp = (a: Stamp | null, b: Stamp | null) =>
  a !== null && b !== null && a.n === b.n && a.w === b.w;

/** The most of this window's own saves remembered between changes followed from another window. */
const OWN_LIMIT = 32;
/** The most stamps a window remembers having taken in. */
const SEEN_LIMIT = 64;

/** The keys a save writes, besides the stamp. */
const KEYS = [
  "saved-themes",
  "theme-settings",
  "themes",
  "theme",
  "extended",
  "bubbles",
  "sidebarPictures",
  "paint",
] as const;

/**
 * A theme's own light or weather with `side`'s as Adjust changed it alone (`own`; null stops that
 * side, undefined leaves it), as a setting: nothing when no side moves.
 */
function aliveWith(alive: Theme["alive"], side: Mode, own: Alive | null | undefined) {
  const sides = { ...alive };
  if (own) sides[side] = own;
  else if (own === null) delete sides[side];
  return Object.keys(sides).length ? { alive: sides } : {};
}

/**
 * What a copy of gallery theme `theme` keeps beside its colours: its subject and where its details
 * fall, its look and its own light or weather. With the same colours, the copy draws the original's
 * own picture; with others, the same picture in its own colours.
 */
function galleryCopy(theme: Theme) {
  // One subject and one seed per theme, the same on both sides.
  const { scene, seed } = landscape(theme, "dark");
  return {
    scene,
    seed,
    look: theme.look ?? DEFAULT_LOOK,
    ...(theme.alive && { alive: theme.alive }),
  };
}

/** A saved scene can take its subject from the name and its details from the id. A copy changes both. */
function keptScene(theme: Theme) {
  if (!hasScene(theme) || theme.art || theme.wallpaper) return {};
  const { scene, seed } = landscape(theme, "dark");
  return { scene, seed };
}

/** A saved theme as it is kept, to tell whether two are the same. */
const recordOf = (theme: Theme) => JSON.stringify(savedRecord(theme));

/** Saved theme `id` in `at` as it is kept; null when `at` has none. */
const recordIn = (at: Appearance, id: string) => {
  const theme = at.saved.find((each) => each.id === id);
  return theme ? recordOf(theme) : null;
};

/** Every earlier theme is still present and unedited, in any order. */
function retainsThemes(before: readonly Theme[], after: readonly Theme[]): boolean {
  if (before.length > after.length) return false;
  const records = new Set(after.map(recordOf));
  return before.every((theme) => records.has(recordOf(theme)));
}

const sameThemes = (a: readonly Theme[], b: readonly Theme[]) =>
  a.length === b.length && retainsThemes(a, b);

/** Whether two appearances hold the same choices and the same saved themes. */
const same = (a: Appearance, b: Appearance) =>
  a.extendedChoice === b.extendedChoice &&
  a.mode === b.mode &&
  a.light === b.light &&
  a.dark === b.dark &&
  a.bubbles === b.bubbles &&
  a.sidebarPictures === b.sidebarPictures &&
  sameThemes(a.saved, b.saved);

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

const choiceChanged = (was: Appearance, now: Appearance) =>
  now.extendedChoice !== was.extendedChoice ||
  now.mode !== was.mode ||
  now.light !== was.light ||
  now.dark !== was.dark;

const selectionChanged = (was: Appearance, now: Appearance) =>
  choiceChanged(was, now) || now.saved !== was.saved;

export function createAppearanceStore(host: AppearanceHost) {
  // A switch away and back still invalidates a design that was already in flight.
  let themeRevision = 0;
  // A chat reversal can replay later local picks. A new save or a selection from another
  // window starts a different history, even if the same theme is eventually chosen again.
  let reversalRevision = 0;
  // Undoing a wallpaper restores the prior theme and switch together. Only
  // this window's choices can be stepped back through in its Undo history.
  let choiceElsewhere = 0;
  let state: Appearance | null = null;
  const listeners = new Set<() => void>();
  const backgroundListeners = new Set<(color: string) => void>();
  let painted: string[] = [];
  /** The colours the last paint showed: the appearance, your messages and the painted values. */
  let shownColours: string | null = null;
  /** The theme the last paint showed, in its appearance and with its own colours. */
  let shownTheme: string | null = null;
  let switchTimer: ReturnType<typeof setTimeout> | undefined;
  /** The background last given to the background listeners. */
  let given: string | null = null;
  let stopSystem: (() => void) | null = null;
  /** A theme painted over the one in use while it is made; nothing of it is kept. */
  let lookDraft: {
    look: Look;
    layout: Layout | undefined;
    /**
     * Adjust's Atmosphere and Light changed alone on a side where the theme's own moves: that
     * side's own as tried, or null for stopped. Undefined leaves it as it is.
     */
    own: Alive | null | undefined;
    revision: number;
  } | null = null;
  let preview: { theme: Theme; side: Mode } | null = null;
  /**
   * The picks made in this window, oldest first, each undone in turn. Anything else that changes
   * what is in use or the saved themes (a theme kept, edited, imported or removed) clears them:
   * Undo then belongs to what did that.
   */
  let picks: readonly ThemePick[] = [];
  let pickId = 0;
  // A save takes over the header Undo but does not undo a mode chosen in the chat.
  let earlierModes: readonly ThemePick[] = [];
  /** This window, in the stamps it makes. */
  const windowId = [...crypto.getRandomValues(new Uint8Array(8))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  /**
   * The stamp storage held when this window last wrote or read it, as `base` is what it held then:
   * the change this window last made and kept, or took in from another window.
   */
  let applied: Stamp | null = null;
  /** The highest count among the stamps this window has, so each it makes is higher. */
  let highest = 0;
  /**
   * The stamps this window has taken in, made or followed, newest last. Storage holding one of
   * these again is a change heard late, and changes nothing; any other is a change to take in.
   */
  let seen: Stamp[] = [];
  const remember = (mark: Stamp) => {
    applied = { n: mark.n, w: mark.w };
    highest = Math.max(highest, mark.n);
    seen = [...seen.slice(1 - SEEN_LIMIT), applied];
  };
  /**
   * What storage held when this window last wrote or read it: what `state` is unless a change
   * wasn't kept. What differs from it lasts for this session.
   */
  let base: Appearance | null = null;
  /**
   * The keys as storage held them, word for word, when this window last wrote or read them. Not
   * `base`: what is read is seen through the address bar (`?theme=`), and storage isn't.
   */
  let held = "";
  /** The keys as storage holds them now. */
  const raw = () => JSON.stringify(KEYS.map((key) => host.read(key)));
  /**
   * What storage held at the last change this window followed from another window (or at launch):
   * what every other window is known to have had.
   */
  let heard: Appearance | null = null;
  /**
   * This window's own saves since then, each with its stamp and the state it wrote. Another
   * window's next stamp says which of them it had seen (`p`); the ones after it, and any it can't
   * place, it never saw, and they are laid over its change and written again.
   */
  let own: { stamp: Stamp; at: Appearance }[] = [];
  /** How many times another window changed or removed each saved theme, while this one was open. */
  const elsewhere = new Map<string, number>();

  const find = (at: Pick<Appearance, "saved">, id: string) =>
    at.saved.find((theme) => theme.id === id) ?? builtIn(id);

  /** A new stamp, after every one this window has; it counts once it is kept. */
  const stamp = (): Stamp => ({ n: Math.max(Date.now(), highest + 1), w: windowId });

  function read(): Appearance {
    if (state) return state;
    state = stored();
    base = state;
    held = raw();
    const mark = readStamp(host.read(STAMP_KEY));
    if (mark) remember(mark);
    heard = state;
    return state;
  }

  function sweepPictures() {
    // Also protect a session-only change and a newer write from another window.
    void collectPictures(() => {
      const used = savedPictureIds(host.read("saved-themes"), host.read("theme-settings"));
      if (!used) return null;
      for (const theme of read().saved)
        for (const id of [theme.wallpaper, theme.wallpaperMotion]) if (id) used.add(id);
      return used;
    }).catch(() => {}); // Colours still work when this device cannot open picture storage.
  }

  /** What storage holds, read as at launch: every value checked, anything unknown left out. */
  function stored(): Appearance {
    const query = new URLSearchParams(host.search());
    const mode = query.get("theme") ?? host.read("theme");
    const pictures = host.read("sidebarPictures");
    const extended = host.read("extended");
    const bubbles = query.get("bubbles") ?? host.read("bubbles");
    const saved = readSavedThemes(host.read("saved-themes"), host.read("theme-settings"));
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
    return resolveAppearance({
      mode: MODES.includes(mode as ModeChoice) ? (mode as ModeChoice) : "dark",
      ...chosen,
      extendedChoice: extended === "on" ? true : extended === "off" ? false : null,
      sidebarPictures: pictures === "small" || pictures === "large" ? pictures : "medium",
      bubbles: bubbles === "neutral" ? "neutral" : "accent",
      saved,
    });
  }

  function resolveAppearance(at: Omit<Appearance, "extended">): Appearance {
    return { ...at, extended: extendedFor(at.extendedChoice, find(at, at[shownMode(at)])) };
  }

  const shownMode = (at: InUse = read()): Mode =>
    at.mode === "system" ? (host.systemLight() ? "light" : "dark") : at.mode;

  const themeOf = (at: Appearance, side: Mode): Theme =>
    find(at, at[side]) ?? builtIn(DEFAULT_THEME_ID)!;

  /** The colours painted over the stylesheet for one appearance; none for the default theme. */
  function tokensFor(at: Appearance, side: Mode, theme = themeOf(at, side)) {
    if (theme.id === DEFAULT_THEME_ID) return {};
    const colors = themeColors(theme[side], side, at.bubbles);
    const picks = theme[side].tokens;
    // Code the theme doesn't color itself takes the borrowed color where it is drawn (app.css).
    for (const key of Object.keys(CODE_BORROWS)) if (!picks?.[key as TokenName]) delete colors[key];
    // Untouched built-in themes keep their colors. Lift a disabled button's label only when an
    // edit can affect its contrast (Bot messages, Background, Text, Muted text, or custom roles).
    const builtInRoles = THEMES.some((each) =>
      (["canvas", "sidebar", "raised", "text", "muted"] as const).every(
        (role) => each[side][role] === theme[side][role],
      ),
    );
    if (picks?.["--bg-bubble"]) {
      colors["--button-disabled-label"] = disabledLabel(colors);
    } else if (!builtInRoles || picks?.["--bg"] || picks?.["--text"] || picks?.["--text-muted"]) {
      const label = disabledLabel(colors);
      if (label !== colors["--text-muted"]) colors["--button-disabled-label"] = label;
    }
    if (picks?.["--bg-inverse"] || picks?.["--text-inverse"])
      colors["--primary-hover"] = primaryHover(colors);
    return colors;
  }

  function background(): string {
    const at = read();
    const side = shownMode(at);
    return tokensFor(at, side)["--bg"] ?? DEFAULT_BACKGROUND[side];
  }

  function paintLook(
    root: NonNullable<ReturnType<AppearanceHost["root"]>>,
    theme: Theme,
    side: Mode,
  ) {
    const draft = lookDraft?.revision === themeRevision ? lookDraft : null;
    const shown = read().extended && (draft || theme.wallpaper || hasScene(theme));
    const look = shown ? (draft?.look ?? theme.look ?? DEFAULT_LOOK) : null;
    for (const field of LOOK_FIELDS) {
      const key = "look" + field[0]!.toUpperCase() + field.slice(1);
      if (!look) delete root.dataset[key];
      else if (root.dataset[key] !== look[field]) root.dataset[key] = look[field];
    }
    // A theme's own light or weather (a gallery theme's, or a copy's kept from it), for the side
    // shown, moves while it has no layout and Adjust hasn't stopped it.
    styleLayout(
      root,
      shown ? ((draft ? draft.layout : theme.layout) ?? null) : null,
      shown ? ((draft?.own !== undefined ? draft.own : theme.alive?.[side]) ?? null) : null,
    );
  }

  /**
   * The page painted for what is in use. `switched`: a theme or mode switch, whose colours fade for
   * a moment when they visibly change; never at launch, for a preview, or with less motion.
   */
  function paint(switched = false) {
    const root = host.root();
    if (!root) return;
    const at = read();
    const side = preview?.side ?? shownMode(at);
    const theme = preview?.theme ?? themeOf(at, side);
    // Only what paint.ts wrote, in its own forms, ever reaches a custom property.
    const tokens = Object.fromEntries(
      Object.entries(tokensFor(at, side, theme)).filter(([, value]) => paintable(value)),
    );
    const colours = JSON.stringify([side, at.bubbles, tokens]);
    const themeShown = JSON.stringify([theme.id, side, theme[side]]);
    const recoloured = colours !== shownColours;
    const rethemed = themeShown !== shownTheme;
    if (
      switched &&
      shownColours !== null &&
      (recoloured || rethemed) &&
      !(host.stillMotion?.() ?? true)
    ) {
      clearTimeout(switchTimer);
      // The colours fade only when what is painted changes.
      if (recoloured) root.classList?.add(SWITCHING_CLASS);
      // The header's picture and title come in for a theme or mode switch. The mark alternates, so
      // each switch starts their fade again, even for a layer that stays.
      if (rethemed) root.dataset.themeSwitch = root.dataset.themeSwitch === "a" ? "b" : "a";
      switchTimer = setTimeout(() => {
        root.classList?.remove(SWITCHING_CLASS);
        delete root.dataset.themeSwitch;
      }, SWITCHING_MS);
    }
    shownColours = colours;
    shownTheme = themeShown;
    for (const name of painted) if (!(name in tokens)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    painted = Object.keys(tokens);
    root.dataset.theme = preview ? side : at.mode;
    root.dataset.palette = preview ? "preview" : theme.id;
    root.dataset.sidebarPictures = at.sidebarPictures;
    const menu = tokens["--bg-raised"];
    for (const kind of ["selected", "hover"]) {
      const fill = tokens[`--bg-${kind}`];
      if (fill && menu && contrastOf(over(fill, menu), menu) < SEEN_FILL)
        root.dataset[`${kind}Fill`] = "unseen";
      else delete root.dataset[`${kind}Fill`];
    }
    paintLook(root, theme, side);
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

  /** One key written, and read back: whether storage now holds it. */
  function put(key: string, value: string | null): boolean {
    try {
      host.write(key, value);
    } catch {
      // Read back below.
    }
    return host.read(key) === value;
  }

  /**
   * The window's whole state written, and its stamp last, each read back. If storage didn't keep
   * one, what was there before is written back as far as it goes and no stamp is written, so
   * another window never hears of it; and false. The state stays as it is either way.
   */
  function save(restored?: KeptTheme["unreadable"]): boolean {
    read();
    // Another window saved since this one last heard: take its change in first, so this write
    // never replaces what it did.
    const newest = readStamp(host.read(STAMP_KEY));
    if (behind(newest)) state = catchUp(newest);
    const at = state!;
    const both = at.light === DEFAULT_THEME_ID && at.dark === DEFAULT_THEME_ID;
    // Both appearances: the first script picks one before it knows what the system shows.
    const light = firstFrame(tokensFor(at, "light"));
    const dark = firstFrame(tokensFor(at, "dark"));
    const plain = !Object.keys(light).length && !Object.keys(dark).length;
    const previous = host.read("saved-themes");
    // With the last theme deleted the list is there and empty: one that is missing was lost, and
    // one that can't be read stays as it is until there is a theme to keep.
    const none = listed(previous) ? "[]" : previous;
    const saved = savedThemesText(at.saved, previous, false, restored) ?? none;
    const settings = settingsBackup(at.saved);
    const values: Array<[string, string | null]> = [
      ["saved-themes", saved],
      ["theme-settings", settings],
      ["themes", both ? null : JSON.stringify({ light: at.light, dark: at.dark })],
      ["theme", at.mode],
      ["extended", at.extendedChoice === null ? null : at.extendedChoice ? "on" : "off"],
      ["sidebarPictures", at.sidebarPictures === "medium" ? null : at.sidebarPictures],
      ["bubbles", at.bubbles === "accent" ? null : at.bubbles],
      ["paint", plain ? null : JSON.stringify({ light, dark })],
    ];
    const before = [...values, [STAMP_KEY, null] as const].map(
      ([key]) => [key, host.read(key)] as const,
    );
    // Storage holds all of it already (a change taken back before it was kept): nothing to write.
    if (values.every(([key, value]) => host.read(key) === value)) {
      base = at;
      held = raw();
      return true;
    }
    // Until the backup is replaced, explicitly mask settings removed by Undo.
    // Finish with the exact original record, without the temporary nulls.
    if (saved !== previous && settings !== host.read("theme-settings")) {
      const masked = savedThemesText(at.saved, previous, true, restored) ?? none;
      if (masked !== saved) {
        values[0] = ["saved-themes", masked];
        values.splice(2, 0, ["saved-themes", saved]);
      }
    }
    const mark = stamp();
    const stampText = JSON.stringify({ ...mark, p: applied } satisfies Written);
    const written = new Set<string>();
    for (const [key, value] of [...values, [STAMP_KEY, stampText] as const]) {
      if (key !== STAMP_KEY && host.read(key) === value) continue;
      written.add(key);
      if (put(key, value)) continue;
      for (const [back, was] of before) if (written.has(back)) put(back, was);
      return false;
    }
    remember(mark);
    base = at;
    held = raw();
    own = [...own.slice(1 - OWN_LIMIT), { stamp: mark, at }];
    return true;
  }

  /**
   * `next` written and painted. A pick keeps what was in use for Undo; `undo` leaves the picks.
   * False when storage didn't keep it: it still applies here, for this session.
   */
  function change(
    next: Appearance,
    how?: PickChange | { undo: true } | { gallery: true },
    restored?: KeptTheme["unreadable"],
  ): boolean {
    const was = read();
    const used = selectionChanged(was, next);
    if (!used && next.bubbles === was.bubbles && next.sidebarPictures === was.sidebarPictures)
      return true;
    if (used) themeRevision++;
    state = resolveAppearance(next);
    // Message style and sidebar picture size repaint the draft without replacing it.
    if (used && (!how || !("gallery" in how))) preview = null;
    const kept = save(restored);
    if (was.saved !== next.saved) sweepPictures();
    if (how && "kind" in how)
      picks = [...picks.slice(1 - PICK_LIMIT), { ...how, id: ++pickId, before: selection(was) }];
    else if (used && !how) {
      if (was.mode !== next.mode) earlierModes = [];
      else {
        for (const step of picks) {
          if (step.kind === "mode") earlierModes = [...earlierModes.slice(1 - PICK_LIMIT), step];
          else if (step.set.mode) earlierModes = [];
        }
      }
      picks = [];
    }
    paint(true);
    for (const listener of listeners) listener();
    return kept;
  }

  /**
   * Whether storage holds a change this window hasn't taken in: a stamp it has never had, or, under
   * the one it last wrote or read, something other than what it held then (another window wrote
   * meanwhile, and this window's stamp went over it). Any other stamp it has had is heard late.
   * Two windows can make stamps in the same moment, so the counts alone can't say which is late.
   */
  function behind(mark: Written | null): mark is Written {
    if (!mark || !base) return false;
    if (!seen.some((each) => sameStamp(each, mark))) return true;
    return sameStamp(mark, applied) && raw() !== held;
  }

  /**
   * Another window's change taken in: what storage holds, read through the same checks as at
   * launch, with this window's own changes laid over it. "Own" is measured from what the writer is
   * known to have had: this window's own save it names as seen (`p`), else what this window last
   * followed. So a save of this window's it never saw is kept and written again, and what it did
   * to something this window had (a theme removed, a choice changed) stands.
   *
   * A choice, or a theme, that the other window left as it was keeps this window's; one it changed
   * takes the saved one, and a theme changed in both stays as saved with this window's beside it
   * as a copy ("NAME copy"), so nothing saved is overwritten and nothing made here is lost.
   */
  function catchUp(mark: Written): Appearance {
    const was = state!;
    const known = own.find((each) => sameStamp(each.stamp, mark.p))?.at ?? heard!;
    const next = stored();
    // What its writer had then is in it too: storage holding that again is heard late.
    if (mark.p) seen = [...seen.slice(1 - SEEN_LIMIT), mark.p];
    remember(mark);
    heard = next;
    own = [];
    base = next;
    held = raw();
    let saved = [...next.saved];
    /** Themes changed in both windows: this window's, under the id it is kept beside the saved one. */
    const beside = new Map<string, string>();
    for (const id of new Set([...was.saved, ...known.saved].map((theme) => theme.id))) {
      const mine = recordIn(was, id);
      const old = recordIn(known, id);
      const there = recordIn(next, id);
      if (there !== old && there !== mine) elsewhere.set(id, (elsewhere.get(id) ?? 0) + 1);
      // Not changed here, or storage holds this window's already.
      if (mine === old || there === mine) continue;
      const theme = was.saved.find((each) => each.id === id);
      const at = theme ? Math.min(was.saved.indexOf(theme), saved.length) : 0;
      if (there === old) {
        saved = saved.filter((each) => each.id !== id);
        if (theme) saved.splice(at, 0, theme);
      } else if (theme) {
        const copy = {
          ...theme,
          ...keptScene(theme),
          id: newThemeId(),
          name: nameAmong(saved, copyStem(theme.name)),
        };
        saved.splice(at, 0, copy);
        beside.set(id, copy.id);
      }
    }
    const pick = <
      K extends "mode" | "light" | "dark" | "bubbles" | "extendedChoice" | "sidebarPictures",
    >(
      key: K,
    ): Appearance[K] =>
      was[key] !== known[key] && next[key] === known[key] ? was[key] : next[key];
    const inUseOn = (side: Mode) => {
      let id = pick(side);
      if (id === was[side]) id = beside.get(id) ?? id;
      return saved.some((theme) => theme.id === id) || builtIn(id) ? id : DEFAULT_THEME_ID;
    };
    const merged = resolveAppearance({
      extendedChoice: pick("extendedChoice"),
      mode: pick("mode"),
      light: inUseOn("light"),
      dark: inUseOn("dark"),
      bubbles: pick("bubbles"),
      sidebarPictures: pick("sidebarPictures"),
      saved,
    });
    const retained = retainsThemes(was.saved, saved);
    if (retained) {
      // Undo holds the exact version it edited. A separate gallery addition
      // leaves all those versions intact, even after reading storage again.
      if (saved.length === was.saved.length) merged.saved = was.saved;
      else {
        const existing = new Map(was.saved.map((theme) => [theme.id, theme]));
        merged.saved = saved.map((theme) => existing.get(theme.id) ?? theme);
      }
    }
    if (selectionChanged(was, merged)) themeRevision++;
    // A separate design adds to the gallery without changing the history of choices.
    const changedChoice = choiceChanged(was, merged);
    if (changedChoice) choiceElsewhere++;
    if (changedChoice || !retained) {
      reversalRevision++;
      picks = [];
      earlierModes = [];
    }
    return merged;
  }

  /**
   * Another window's change, followed once, and only when storage holds one this window hasn't
   * taken in (`behind`), so one that comes late never puts back an older state. What this window
   * holds that storage now doesn't (a save the other window never saw, or a change not kept yet)
   * is written again. A changed choice, edit or removal clears this window's picks.
   */
  function follow(key: string | null) {
    if (key !== null && key !== STAMP_KEY) return;
    // Nothing read yet: the first read sees what storage holds.
    if (!state || !base) return;
    const mark = readStamp(host.read(STAMP_KEY));
    if (!behind(mark)) return;
    const was = state;
    state = catchUp(mark);
    if (!same(state, base)) save();
    const now = state;
    const used = selectionChanged(was, now);
    if (!used && now.bubbles === was.bubbles && now.sidebarPictures === was.sidebarPictures) return;
    paint(true);
    for (const listener of listeners) listener();
  }

  /** `stem`, or with a number after it when a theme in `saved` or the gallery has that name. */
  function nameAmong(saved: readonly Theme[], stem: string, ignore?: string) {
    const taken = (name: string) =>
      [...saved, ...THEMES].some(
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

  /** `stem`, or with a number after it when another theme already has that name. */
  const uniqueName = (stem: string, ignore?: string) => nameAmong(read().saved, stem, ignore);

  /** What a copy of `theme` keeps beside its colours, for Duplicate and Customize a copy alike. */
  function copySettings(at: Appearance, theme: Theme) {
    if (theme.saved) return { ...themeSettings(theme, "write"), ...keptScene(theme) };
    // With the switch unset the app's own theme is plain, and a copy is not: its copy keeps
    // colours only, so a copy brings no picture, look or weather the original didn't show.
    return at.extendedChoice === null && theme.id === DEFAULT_THEME_ID ? {} : galleryCopy(theme);
  }

  // A new design supplies both appearances. Switching on can bring back a different theme for each.
  function checkWallpaper(at: Appearance, design?: Theme): Refusal | undefined {
    for (const mode of SIDES) {
      const line = host.checkScene?.(design ?? themeOf(at, mode), mode);
      if (line) return { refused: line };
    }
  }

  /**
   * Keep `theme` among the saved ones (a new one first, an edited one where it was) and use it for
   * both appearances, a copy only for the one in use where they differ, and an `edit` for that one
   * alone. A late design goes into the gallery alone, keeping even the Undo picks for the newer
   * selection. It never paints a temporary switch or writes one for other windows.
   */
  function saveTheme(
    theme: Omit<Theme, "saved">,
    show?: Mode | "gallery" | "matching",
    source?: "studio" | "wallpaper" | "adjust" | "restore" | "copy" | "duplicate" | "edit",
  ): KeptTheme | Refusal {
    // Whoever calls this, what is kept is colours read here and written out as `#rrggbb`.
    const checked = (palette: ThemePalette): ThemePalette => {
      const out = {} as Palette;
      for (const [, role] of FILE_COLOURS) {
        const colour = colourOf(palette[role]);
        if (!colour) throw new Error(`${role} isn't a color.`);
        out[role] = colour;
      }
      const tokens = readOverrides(palette.tokens);
      if (tokens === null) throw new Error(THEME_FILE_LINES.notTheme);
      return tokens ? { ...out, tokens } : out;
    };
    const light = checked(theme.light);
    const dark = checked(theme.dark);
    // A different window can fill the last place before its storage event arrives.
    if (!read().saved.some((each) => each.id === theme.id)) follow(STAMP_KEY);
    const at = read();
    const editing = at.saved.findIndex((each) => each.id === theme.id);
    const name = cleanName(theme.name) || "Untitled";
    if (editing < 0) {
      const full = atCapacity(at, name, "save");
      if (full) return full;
    }
    // Made by the theme designer: as the caller says, else as the theme saved over was.
    const designed = theme.designed ?? (editing >= 0 ? at.saved[editing]!.designed : undefined);
    const previous =
      editing >= 0 && source !== "restore" ? themeSettings(at.saved[editing]!, "write") : {};
    if (theme.wallpaper) delete previous.art;
    // Light or weather moves over the whole drawn scene it came with: a new picture, drawing or
    // scene, or a framing, drops it. Adjust gives what it keeps.
    if (
      theme.wallpaper ||
      theme.art ||
      theme.layout ||
      (theme.scene && theme.scene !== previous.scene) ||
      source === "adjust"
    )
      delete previous.alive;
    // A new subject, drawing or picture has details of its own.
    if (theme.wallpaper || theme.art || (theme.scene && theme.scene !== previous.scene))
      delete previous.seed;
    const kept: Theme = {
      id: editing >= 0 ? theme.id : newThemeId(),
      name: uniqueName(name, editing >= 0 ? theme.id : undefined),
      light,
      dark,
      saved: true,
      // Colour edits and refinements supply only the palettes.
      ...previous,
      ...themeSettings(theme, "write"),
      ...(designed ? { designed } : {}),
    };
    // A copy made before seeds were kept can take its details from its colours. An edit moves none.
    const edited = at.saved[editing];
    if (
      edited?.scene &&
      edited.scene === kept.scene &&
      kept.seed === undefined &&
      !kept.wallpaper &&
      !kept.art &&
      source !== "restore"
    ) {
      const { seed } = landscape(edited, "dark");
      if (seed !== landscape(kept, "dark").seed) kept.seed = seed;
    }
    // A drawing can arrive for the gallery after the person switches to Colors only.
    const studioDrawing = source === "studio" && kept.art !== undefined;
    const extendedDesign =
      (source === "studio" || source === "adjust" || source === "copy") &&
      extendedFor(at.extendedChoice, kept);
    if (studioDrawing || extendedDesign) {
      const problem = checkWallpaper(at, kept);
      if (problem) return problem;
    }
    const saved =
      editing >= 0 ? at.saved.map((each, i) => (i === editing ? kept : each)) : [kept, ...at.saved];
    // With no switch choice, the new wallpaper already enables its own scene.
    const enable = source === "wallpaper" && at.extendedChoice === false;
    // An art edit, or a copy, leaves another theme chosen for the other side.
    const copied =
      source === "copy" || source === "duplicate" || (source === "adjust" && editing < 0);
    const oneSide = source === "edit" || ((show === "matching" || copied) && at.light !== at.dark);
    const selection: Partial<Pick<InUse, Mode>> = oneSide
      ? { [shownMode(at)]: kept.id }
      : { light: kept.id, dark: kept.id };
    if (show !== "gallery") reversalRevision++;
    const done =
      show === "gallery"
        ? change({ ...at, saved }, { gallery: true })
        : change(
            {
              ...at,
              saved,
              extendedChoice: enable ? true : at.extendedChoice,
              ...selection,
              mode:
                show && show !== "matching" && !oneSide && at.mode !== "system" ? show : at.mode,
            },
            source === "adjust"
              ? {
                  kind: "adjust",
                  set: selection,
                  theme: kept,
                  previous: at.saved[editing],
                }
              : undefined,
          );
    return {
      theme: kept,
      ...(enable ? { enabledExtended: true as const } : {}),
      at: editing >= 0 ? editing : 0,
      before: { mode: at.mode, light: at.light, dark: at.dark },
      kept: done,
    };
  }

  /**
   * Take a saved theme away; what used it goes back to the default. Undo with `restore`. Null when
   * there is no such theme.
   */
  function deleteTheme(id: string): KeptTheme | null {
    const at = read();
    const index = at.saved.findIndex((theme) => theme.id === id);
    if (index < 0) return null;
    const theme = at.saved[index]!;
    const unreadable = deletedOverrides(host.read("saved-themes"), id);
    const done = change({
      ...at,
      saved: at.saved.filter((each) => each.id !== id),
      light: at.light === id ? DEFAULT_THEME_ID : at.light,
      dark: at.dark === id ? DEFAULT_THEME_ID : at.dark,
    });
    return {
      theme,
      ...(unreadable && { unreadable }),
      at: index,
      before: { mode: at.mode, light: at.light, dark: at.dark },
      kept: done,
    };
  }

  // An inline Undo can remove a step in the middle. Reapply only what later picks set,
  // updating their own Undo destinations without changing their identities.
  function replay(base: Selection, steps: readonly ThemePick[], saved = read().saved) {
    const at = read();
    const known = (id: string) => (find({ ...at, saved }, id) ? id : DEFAULT_THEME_ID);
    let next = {
      extendedChoice: base.extendedChoice,
      mode: base.mode,
      light: known(base.light),
      dark: known(base.dark),
    };
    picks = steps
      .map((step) => {
        const before = next;
        next = { ...before, ...step.set };
        next.light = known(next.light);
        next.dark = known(next.dark);
        return { ...step, before };
      })
      .slice(-PICK_LIMIT);
    const result = { ...at, ...next, saved };
    if (!selectionChanged(at, result)) {
      for (const listener of listeners) listener();
      return true;
    }
    // Removing a gallery-only design leaves the current draft painted.
    return change(result, choiceChanged(at, result) ? { undo: true } : { gallery: true });
  }

  return {
    get: read,
    /** Take in any save already on disk, even if its storage event hasn't arrived yet. */
    themeRevision() {
      follow(STAMP_KEY);
      return themeRevision;
    },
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
    /**
     * Paint the page, follow the system while "system" is chosen, and follow changes made in
     * another window. Once; later calls do nothing.
     */
    start() {
      if (stopSystem) return;
      paint();
      sweepPictures();
      host.onStored?.(follow);
      stopSystem = host.onSystemChange(() => {
        if (read().mode !== "system") return;
        // A new object, so what reads the store sees the change.
        state = resolveAppearance(read());
        themeRevision++;
        paint(true);
        for (const listener of listeners) listener();
      });
    },
    /** A mode chosen: Undo puts back what was in use before. False when it lasts for this session. */
    chooseMode(mode: ModeChoice): boolean {
      return change({ ...read(), mode }, { kind: "mode", set: { mode } });
    },
    chooseExtended(extended: boolean) {
      const at = read();
      if (extended && !at.extended) {
        const problem = checkWallpaper(at);
        if (problem) return { line: problem.refused };
      }
      if (
        !change(
          { ...at, extendedChoice: extended },
          { kind: "extended", set: { extendedChoice: extended } },
        )
      )
        return { line: SESSION_LINE };
    },
    chooseSidebarPictures(sidebarPictures: Appearance["sidebarPictures"]): boolean {
      // Choosing an unsaved size again retries its save. A theme picked again stays no change (F-786).
      if (sidebarPictures === read().sidebarPictures && base?.sidebarPictures !== sidebarPictures) {
        const kept = save();
        // A save can take in what another window wrote before its event came.
        paint(true);
        for (const listener of listeners) listener();
        return kept;
      }
      return change({ ...read(), sidebarPictures });
    },

    chooseBubbles(bubbles: Bubbles): boolean {
      return change({ ...read(), bubbles });
    },
    /**
     * Use `id` for both appearances. Light or dark stays as it is; with "system" both follow the
     * system. `side` uses it for that one appearance only and shows it. False when it lasts for
     * this session.
     */
    chooseTheme(id: string, side?: Mode): boolean {
      const at = read();
      if (!find(at, id)) return true;
      const set: Partial<InUse> = side
        ? { [side]: id, ...(at.mode === "system" ? {} : { mode: side }) }
        : { light: id, dark: id };
      return change({ ...at, ...set }, { kind: "theme", set });
    },
    /** The picks Undo can step back through, oldest first. */
    picks: () => picks,
    /**
     * The change undoing the last pick takes back, as Undo names it: "theme switch", "appearance
     * change", "extended style" or "colors only", "theme edit" or "new theme" (#3376). Undefined
     * with no pick.
     */
    undoes(): string | undefined {
      const last = picks.at(-1);
      if (!last) return undefined;
      if (last.kind === "adjust") return last.previous ? "theme edit" : "new theme";
      if (last.kind === "extended") return read().extended ? "extended style" : "colors only";
      return last.kind === "mode" ? "appearance change" : "theme switch";
    },
    hasPick(id: number) {
      return picks.some((pick) => pick.id === id) || earlierModes.some((pick) => pick.id === id);
    },
    /** Without an id, undo the last pick as in the Studio header. */
    undoPick(id = picks.at(-1)?.id): boolean | Refusal {
      follow(STAMP_KEY);
      if (earlierModes.some((step) => step.id === id)) {
        let mode = earlierModes[0]!.before.mode;
        earlierModes = earlierModes
          .filter((step) => step.id !== id)
          .map((step) => {
            const before = { ...step.before, mode };
            mode = step.set.mode!;
            return { ...step, before };
          });
        return replay({ ...(picks[0]?.before ?? read()), mode }, picks);
      }
      const removed = picks.find((pick) => pick.id === id);
      if (!removed) return true;
      if (removed.kind === "extended" && !read().extended && removed === picks.at(-1)) {
        const problem = checkWallpaper(read());
        if (problem) return problem;
      }
      const saved = read().saved;
      return replay(
        picks[0]!.before,
        picks.filter((pick) => pick.id !== id),
        removed.kind === "adjust"
          ? saved.flatMap((entry) =>
              entry !== removed.theme ? [entry] : removed.previous ? [removed.previous] : [],
            )
          : saved,
      );
    },
    /** Undo of a chat undo. Put the pick back in its original place. */
    restorePick(pick: ThemePick): boolean | Refusal {
      if (
        pick.set.extendedChoice &&
        !read().extended &&
        !picks.some((p) => p.id > pick.id && p.kind === "extended")
      ) {
        const problem = checkWallpaper(read());
        if (problem) return problem;
      }
      const steps = [...picks, pick].sort((a, b) => a.id - b.id);
      const at = read();
      let saved = at.saved;
      if (pick.kind === "adjust") {
        if (saved.find((each) => each.id === pick.theme.id) !== pick.previous)
          return { refused: SELECTION_CHANGED };
        if (!pick.previous) {
          const full = atCapacity(at, pick.theme.name, "bring back");
          if (full) return full;
          saved = [pick.theme, ...saved];
        } else {
          saved = saved.map((each) => (each === pick.previous ? pick.theme : each));
        }
      }
      return replay(picks[0]?.before ?? at, steps, saved);
    },
    /** Bring back just the saved theme that a chat undo removed or changed. */
    restoreDesign(
      theme: Theme,
      index: number,
      before: Selection,
      after: Selection,
    ): boolean | Refusal {
      const at = read();
      const saved = at.saved.filter((each) => each.id !== theme.id);
      if (saved.length === at.saved.length) {
        const full = atCapacity(at, theme.name, "bring back");
        if (full) return full;
      }
      saved.splice(Math.min(index, saved.length), 0, theme);
      // A later save can have selected another theme since this undo.
      const base = picks[0]?.before ?? at;
      return replay(
        {
          extendedChoice:
            base.extendedChoice === after.extendedChoice
              ? before.extendedChoice
              : base.extendedChoice,
          mode: base.mode === after.mode ? before.mode : base.mode,
          light: base.light === after.light ? before.light : base.light,
          dark: base.dark === after.dark ? before.dark : base.dark,
        },
        picks,
        saved,
      );
    },
    /** What was in use put back, in one write: a refinement's Undo. False: for this session. */
    putBack(before: InUse): boolean {
      const at = read();
      const known = (id: string) => (find(at, id) ? id : DEFAULT_THEME_ID);
      return change({
        ...at,
        mode: before.mode,
        light: known(before.light),
        dark: known(before.dark),
      });
    },
    reversalRevision: () => reversalRevision,
    /** A refinement can be undone back to this version. An edit in another window ends
     * the original Undo permanently, even if it later puts the same colors back. */
    savedVersion(theme: Theme, trackSelection = true) {
      const choice = choiceElsewhere;
      const mark = elsewhere.get(theme.id);
      const record = recordOf(theme);
      return (sync = false) => {
        if (sync) follow(STAMP_KEY);
        if (trackSelection && theme.wallpaper && choice !== choiceElsewhere) return false;
        if (elsewhere.get(theme.id) !== mark) return false;
        const current = read().saved.find((each) => each.id === theme.id);
        return current === theme || (current !== undefined && recordOf(current) === record);
      };
    },
    /**
     * Whether storage holds saved theme `id`: counted and marked as saved. One made here that
     * storage didn't keep is not, until a later change is kept with it.
     */
    keeps(id: string): boolean {
      read();
      return base?.saved.some((theme) => theme.id === id) === true;
    },
    /** Whether this window shows changes storage doesn't hold, which last for this session. */
    unkept: () => base !== null && state !== null && !same(state, base),
    uniqueName,
    saveTheme,
    // A trial changes only the presentation, never the selection, Undo list or storage.
    previewLook(look: Look | null, revision = themeRevision, layout?: Layout, own?: Alive | null) {
      lookDraft = look ? { look, layout, own, revision } : null;
      const root = host.root();
      if (root) paintLook(root, themeOf(read(), shownMode()), shownMode());
    },
    adjustTheme(
      look: Look,
      revision: number,
      wallpaperContrast?: ArtContrast,
      layout?: Layout,
      /** The shown side's own light or weather as changed alone; null stops it. */
      own?: Alive | null,
      openedOn?: Mode,
    ): KeptTheme | Refusal {
      follow(STAMP_KEY);
      const side = shownMode();
      // The system can switch sides before its change event advances the revision.
      if (themeRevision !== revision || !read().extended || (openedOn && openedOn !== side))
        return { refused: SELECTION_CHANGED };
      const theme = themeOf(read(), side);
      const { alive, ...copy } = theme.saved
        ? theme
        : { ...theme, id: "", name: copyStem(theme.name), ...galleryCopy(theme) };
      return saveTheme(
        {
          ...copy,
          // A copy keeps its own light or weather over its whole picture, with the shown side's as
          // changed alone; a layout replaces it.
          ...(layout ? {} : aliveWith(alive, side, own)),
          look,
          ...(layout ? { layout } : {}),
          ...(theme.wallpaper && wallpaperContrast ? { wallpaperContrast } : {}),
        },
        side,
        "adjust",
      );
    },
    /**
     * A copy of a theme, saved and used: "NAME copy", looking as the original does. `unkept` says
     * whether it was kept.
     */
    duplicateTheme(id: string): Theme | Refusal | null {
      // The switch as another window may have just set it.
      follow(STAMP_KEY);
      const at = read();
      const theme = find(at, id);
      if (!theme) return null;
      const result = saveTheme(
        {
          id: "",
          name: uniqueName(copyStem(theme.name)),
          ...copySettings(at, theme),
          light: theme.light,
          dark: theme.dark,
        },
        undefined,
        "duplicate",
      );
      return "refused" in result ? result : result.theme;
    },
    /**
     * Customize a copy of gallery theme `of`, saved and used: `theme`'s name and colours with what
     * Duplicate keeps beside them, checked for readable text as Adjust's copy is.
     */
    saveCopy(of: Theme, theme: Omit<Theme, "saved">, show?: Mode): KeptTheme | Refusal {
      // The switch as another window may have just set it.
      follow(STAMP_KEY);
      return saveTheme({ ...theme, ...copySettings(read(), of) }, show, "copy");
    },
    /**
     * The copy the theme panel saves when saved theme `of` changed or went in another window while
     * it was being edited: `draft`'s colours as "NAME copy", keeping the details `of` draws with.
     */
    conflictCopy(of: Theme, draft: Omit<Theme, "saved">, name: string): Omit<Theme, "saved"> {
      return { ...of, ...draft, ...keptScene(of), id: "", name: copyStem(name) };
    },
    /**
     * The theme panel's Save of saved theme `of`: `draft` in its place, or a copy where another
     * window changed or removed it meanwhile (`conflict`). It is used for the appearance in use, and
     * for the other one only if that was already using `of`. `used`: which were, as the panel opened.
     */
    saveEdit(
      of: Theme,
      draft: Omit<Theme, "saved">,
      show: Mode,
      conflict: "changed" | "removed" | null,
      used: Readonly<Record<Mode, boolean>>,
    ): KeptTheme | Refusal {
      // The choice as another window may have just made it.
      follow(STAMP_KEY);
      const other = shownMode() === "dark" ? "light" : "dark";
      const now = read()[other];
      // The default took the removed theme's place.
      const follows =
        now === of.id || (conflict === "removed" && used[other] && now === DEFAULT_THEME_ID);
      const saved = conflict ? this.conflictCopy(of, draft, draft.name) : draft;
      return saveTheme(saved, show, follows ? undefined : "edit");
    },
    deleteTheme,
    /**
     * Undo for a delete: the theme back where it stood, and back in use where it was. False when it
     * lasts for this session.
     */
    restoreTheme(undo: KeptTheme): boolean | Refusal {
      follow(STAMP_KEY);
      const at = read();
      if (at.saved.some((theme) => theme.id === undo.theme.id)) return true;
      const full = atCapacity(at, undo.theme.name, "bring back");
      if (full) return full;
      // Another window can reuse the name while this one still offers Undo.
      const name = uniqueName(undo.theme.name);
      const restored = name === undo.theme.name ? undo.theme : { ...undo.theme, name };
      const saved = [...at.saved];
      saved.splice(Math.min(undo.at, saved.length), 0, restored);
      const back = (side: Mode) =>
        undo.before[side] === undo.theme.id && at[side] === DEFAULT_THEME_ID
          ? undo.theme.id
          : at[side];
      return change(
        { ...at, saved, light: back("light"), dark: back("dark") },
        undefined,
        undo.unreadable,
      );
    },
    /**
     * Undo for an install, only while nothing has followed it: `live` turns false for good once any
     * theme or mode is picked or any saved theme changes (each moves `themeRevision`), or once
     * anything else is written to the appearance on this device, in this window or another (each
     * write makes a new stamp). Another window that switches away and back leaves the same choice
     * but not the same stamp. So Undo never takes back later work. `undo` checks again, after
     * taking in another window's saves, just before it applies, and does nothing once it isn't live.
     */
    installUndo(installed: KeptTheme): { live: () => boolean; undo: () => boolean } {
      // Use the stamp this window wrote. Storage may already hold a later edit by the time the
      // notice opens. Its render must never follow a write, repaint or notify other subscribers.
      const stamp = applied;
      const at = themeRevision;
      const live = () => {
        if (themeRevision !== at || applied !== stamp || !read().saved.includes(installed.theme))
          return false;
        const latest = host.read(STAMP_KEY);
        return stamp ? sameStamp(stamp, readStamp(latest)) : latest === null;
      };
      return { live, undo: () => this.uninstallTheme(installed, live) };
    },
    /**
     * Undo for an install: the theme it saved taken away, and what was in use before back (a theme
     * removed since then gives way to the default). False when it lasts for this session.
     */
    uninstallTheme(installed: KeptTheme, live?: () => boolean): boolean {
      follow(STAMP_KEY);
      if (live && !live()) return false;
      const at = read();
      if (!at.saved.some((theme) => theme.id === installed.theme.id)) return true;
      const saved = at.saved.filter((theme) => theme.id !== installed.theme.id);
      const back = (id: string) =>
        saved.some((theme) => theme.id === id) || builtIn(id) ? id : DEFAULT_THEME_ID;
      return change({
        ...at,
        saved,
        mode: installed.before.mode,
        light: back(installed.before.light),
        dark: back(installed.before.dark),
      });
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
    keepDraft(draft: ThemeDraft, side?: Mode, made?: { designed: true } & ThemeSettings) {
      const checked = draftPalettes(draft);
      if (!checked.ok) return checked;
      const kept = saveTheme(
        { id: "", name: checked.name, light: checked.light, dark: checked.dark, ...made },
        side,
        made ? "studio" : undefined,
      );
      if ("refused" in kept) return { ok: false as const, line: kept.refused };
      return { ok: true as const, theme: kept.theme, undo: kept, kept: kept.kept };
    },
    /**
     * Undo for a keep or a save of a new theme: the theme goes, and what was in use comes back.
     * False when it lasts for this session.
     */
    undoKeep(undo: KeptTheme, keepLaterChoices = false): boolean {
      const at = read();
      if (keepLaterChoices) {
        const base = picks[0]?.before ?? at;
        const back = (side: Mode) =>
          base[side] === undo.theme.id ? undo.before[side] : base[side];
        const saved = at.saved.filter((each) => each.id !== undo.theme.id);
        const remaining = picks.filter(
          ({ set }) => set.dark !== undo.theme.id && set.light !== undo.theme.id,
        );
        return replay(
          {
            extendedChoice: base.extendedChoice,
            mode: base.mode,
            light: back("light"),
            dark: back("dark"),
          },
          remaining,
          saved,
        );
      }
      const known = (id: string) => id === undo.theme.id || find(at, id);
      return change({
        ...at,
        saved: at.saved.filter((theme) => theme.id !== undo.theme.id),
        extendedChoice: undo.enabledExtended ? false : at.extendedChoice,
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
      picture?: Required<Pick<Theme, "wallpaper" | "wallpaperContrast">>,
    ):
      | { ok: true; theme: Theme; line: string; kept: boolean }
      | { ok: false; line: string; full?: true } {
      const file = readThemeFile(text);
      if (!file.ok) return file;
      // Light or weather moves only over a drawn scene: a file's picture replaces it.
      const { alive, seed, ...rest } = file;
      const result = saveTheme({
        id: "",
        ...rest,
        ...(picture ?? { ...(alive && { alive }), ...(seed !== undefined && { seed }) }),
      });
      if ("refused" in result) return { ok: false, line: result.refused, full: true };
      const { theme, kept } = result;
      const colorsOnly =
        file.extras && !picture && !file.scene && !file.look && !file.layout && !file.art;
      return { ok: true, theme, line: THEME_FILE_LINES.imported(theme.name, colorsOnly), kept };
    },
  };
}

export type AppearanceStore = ReturnType<typeof createAppearanceStore>;

/** The window's own page and storage. Every access is guarded: storage can be missing or throw. */
function windowHost(): AppearanceHost {
  const media = () => globalThis.matchMedia?.("(prefers-color-scheme: light)");
  return {
    checkScene(theme, mode) {
      if (typeof document === "undefined") return;
      return checkScene(theme, mode);
    },
    read(key) {
      try {
        return globalThis.localStorage?.getItem(`clawtrate.${key}`) ?? null;
      } catch {
        return null;
      }
    },
    // A write that throws is the store's to handle: it reads every write back.
    write(key, value) {
      if (value === null) globalThis.localStorage?.removeItem(`clawtrate.${key}`);
      else globalThis.localStorage?.setItem(`clawtrate.${key}`, value);
    },
    onStored(listener) {
      // Another window on this device changed storage; this window's own writes never come here.
      const heard = (event: StorageEvent) => {
        if (event.key === null) listener(null);
        else if (event.key.startsWith("clawtrate.")) listener(event.key.slice("clawtrate.".length));
      };
      globalThis.addEventListener?.("storage", heard);
      return () => globalThis.removeEventListener?.("storage", heard);
    },
    search: () => globalThis.location?.search ?? "",
    systemLight: () => media()?.matches === true,
    stillMotion: () =>
      globalThis.document?.documentElement.dataset.motion === "reduce" ||
      (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true),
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
