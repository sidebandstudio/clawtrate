import type { MovingRead } from "../moving-read.ts";
// What the theme designer needs from the appearance store, handed in as a prop. The designer works
// out no colours and keeps no themes of its own: making six colours into every token, keeping text
// readable, naming a theme apart from the others, and saving are the store's.

import type { Theme } from "../themes.ts";
import type { ThemeSettings } from "../theme-settings.ts";
import type { ArtContrast } from "../art-contrast.ts";

/** One appearance's six colours, each `#rrggbb` as the designer wrote it. */
export type ThemeColours = {
  background: string;
  sidebar: string;
  accent: string;
  /** The fill behind the person's own messages. */
  messages: string;
  text: string;
  secondary: string;
};

/** A theme the designer read from an answer, or the one in use, for a question that refines it. */
export type DesignedTheme = Pick<ThemeSettings, "scene" | "look" | "layout" | "art"> & {
  /** Checked edit scope, kept with the answer while the selection can change. */
  change?: "art" | "ui" | "both";
  artwork?: ThemeSettings;
  name: string;
  light: ThemeColours;
  dark: ThemeColours;
};

/** A theme the store has saved and put in use. */
export type KeptTheme = {
  /** Its name as the store kept it, which can differ from the one asked for ("Harbour 2"). */
  name: string;
  /** True when storage didn't keep it: it is in use in this window, for this session. */
  session?: boolean;
  /**
   * Puts back what was there before: the theme removed, or its earlier colours; once. With the
   * store's line when that is put back for this session only.
   */
  undo(): void | { line: string };
  /** Whether this turn's saved version is still present. On a press, check pending writes too. */
  live?(sync?: boolean): boolean;
};

/** A theme picked in the gallery or a mode chosen, which Undo puts back. */
export type HostPick = { kind: "theme" | "mode" | "extended" | "adjust" };

export const SELECTION_CHANGED = "The selection changed. I kept your latest theme.";

export interface ThemeDesignerHost {
  /** The theme in use now, on the appearance shown, as six colours for each appearance. */
  current(extended?: boolean): DesignedTheme;
  /**
   * The theme in use as one string, its id, name and saved colours, which changes whenever any of
   * them does. Words parked for refining it come back only while this is the same.
   */
  mark(): string;
  /** Stable across changes to the theme's name or colors. */
  themeId?(): string;
  /** Check the painted palette on both appearances for this turn's inspection. */
  checkContrast?(id?: string): boolean;
  hasWallpaper?(): boolean;
  picture?(): { id: string; generated: boolean } | undefined;
  illustrationPreview?(id: string, source?: Theme): Promise<string>;
  prepareArtwork?(
    theme: DesignedTheme,
    url: string,
    active: () => boolean,
    saving: () => void,
    source?: Theme,
  ): Promise<ThemeSettings>;
  /**
   * The picture stays on this device. Commit only while its draft is still current. With
   * `moving`, `url` is its still frame and the wallpaper moves (#3353).
   */
  wallpaper?(
    url: string,
    active: () => boolean,
    moving?: MovingRead,
  ): Promise<KeptTheme | { refused: string } | undefined>;
  /** The original theme, including any local wallpaper, pinned for this refinement. */
  source?(): Theme;
  checkRefinement?(theme: DesignedTheme, source?: Theme): Promise<ArtContrast> | undefined;
  /** A newer choice won. Keep a separate result without selecting it or editing either theme. */
  saveAside?(
    theme: DesignedTheme,
    source?: Theme,
    pictureContrast?: ArtContrast,
  ): { target: string; name: string; session: boolean; reversal: KeptTheme } | { refused: string };
  /** Whether the theme in use is one the designer made, as the store keeps it. */
  designed?(): boolean;
  extended?(): boolean;
  chooseExtended?(on: boolean): { line: string } | undefined;
  /** The picks Undo can step back through, oldest first; the same list until one is made. */
  picks?(): readonly HostPick[];
  /** The change undoing the last pick takes back, as Undo names it: "theme switch" (#3376). */
  undoes?(): string | undefined;
  /** The last pick undone: what was in use before it; with the store's line when for this session. */
  undoPick?(): void | { line: string };
  /** The appearance shown now, which the designer's header draws its swatches and light in. */
  mode?(): "light" | "dark";
  /** Changes whenever the selection, appearance mode or saved themes change. */
  revision?(): number;
  /** Called as the picks or the theme in use change. */
  subscribe?(listener: () => void): () => void;
  /**
   * Saves `theme` as a new theme and uses it across the app at once; or the store's own plain line
   * for why it didn't.
   */
  keep(theme: DesignedTheme): KeptTheme | { refused: string };
  /**
   * Saves `theme`'s colours over the theme in use, which keeps its name, as Edit theme does. A
   * built-in theme can't change: a copy of it is made first (`copied`), as Customize a copy does,
   * and later refinements save over that copy. It lands on the theme in use now.
   */
  refine(
    theme: DesignedTheme,
    pictureContrast?: ArtContrast,
  ): (KeptTheme & { copied: boolean }) | { refused: string };
}
