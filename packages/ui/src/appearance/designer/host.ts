// What the theme designer needs from the appearance store, handed in as a prop. The designer works
// out no colours and keeps no themes of its own: making six colours into every token, keeping text
// readable, naming a theme apart from the others, and saving are the store's.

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
export type DesignedTheme = { name: string; light: ThemeColours; dark: ThemeColours };

/** A theme the store has saved and put in use. */
export type KeptTheme = {
  /** Its name as the store kept it, which can differ from the one asked for ("Harbour 2"). */
  name: string;
  /** Puts back what was there before: the theme removed, or its earlier colours; once. */
  undo(): void;
};

export interface ThemeDesignerHost {
  /** The theme in use now, on the appearance shown, as six colours for each appearance. */
  current(): DesignedTheme;
  /**
   * Saves `theme` as a new theme and uses it across the app at once; or the store's own plain line
   * for why it didn't.
   */
  keep(theme: DesignedTheme): KeptTheme | { refused: string };
  /**
   * Saves `theme`'s colours over the theme in use, which keeps its name, as Edit theme does. A
   * built-in theme can't change: a copy of it is made first (`copied`), as Customize a copy does,
   * and later refinements save over that copy.
   */
  refine(theme: DesignedTheme): (KeptTheme & { copied: boolean }) | { refused: string };
}
