// The theme designer's host on the window's appearance store: a new theme is the store's own keep
// (`keepDraft`), and a refinement is saved over the theme in use as Edit theme saves it, or over a
// copy of a built-in theme, made first as Customize a copy makes one. Nothing is stored here.

import { contrastOf, paletteFrom, type Mode, type Palette } from "../colour.ts";
import { appearanceStore, coloursOf, SESSION_LINE, type AppearanceStore } from "../store.ts";
import { themeColors } from "../theme-overrides.ts";
import { artworkPreview } from "./picture.ts";
import { wasGenerated, rememberGeneration } from "./image-plan.ts";
import { DEFAULT_LOOK, themeSettings, type ThemeSettings } from "../theme-settings.ts";
import { loadWallpaper, saveWallpaper, photoFile } from "../wallpaper.ts";
import { saveMoving } from "../moving-read.ts";
import { landscape } from "../landscape.ts";
import { SELECTION_CHANGED } from "./session.ts";
import { NAME_LIMIT } from "../theme-file.ts";
import type { Theme } from "../themes.ts";
import type { DesignedTheme, ThemeColours, ThemeDesignerHost } from "./host.ts";

// An Extended edit receives six roles. Preserve the other four, including
// any custom colours from an imported theme, in the check and the save.
const paletteOf = (side: Mode, six: ThemeColours, existing?: Palette) =>
  paletteFrom(side, {
    ...existing,
    canvas: six.background,
    sidebar: six.sidebar,
    accent: six.accent,
    message: six.messages,
    text: six.text,
    second: six.secondary,
  });

// Use the request that produced this answer, even if the switch changed while
// the wallpaper was being checked. Colors only derives the other four roles.
function palettesOf(theme: DesignedTheme, source?: Theme) {
  const base = theme.change || theme.artwork ? source : undefined;
  return {
    light: paletteOf("light", theme.light, base?.light),
    dark: paletteOf("dark", theme.dark, base?.dark),
  };
}

// A newly generated picture replaces the drawing. Keep the previous settings
// intact so Undo can restore the exact drawing.
function inheritedSettings(source: ThemeSettings | undefined, replacement?: ThemeSettings) {
  const settings = source ? themeSettings(source, "read") : {};
  // A new design isn't a copy: it never brings the source's light or weather. A refinement keeps
  // the theme's own through the save, unless it changes or frames the picture.
  delete settings.alive;
  // Nor where its details fall, which a refinement keeps through the save as well.
  delete settings.seed;
  // A new picture replaces the drawing, and a moving wallpaper whose still frame it was.
  if (replacement?.wallpaper) {
    delete settings.art;
    delete settings.wallpaperMotion;
  }
  return settings;
}

/** The host on `given`, or on the window's store, which is asked for only when it is used. */
export function storeHost(given?: AppearanceStore): ThemeDesignerHost {
  const of = () => given ?? appearanceStore();
  return {
    current(extended) {
      const store = of();
      const theme = store.shownTheme();
      const palette = {
        name: theme.name,
        light: coloursOf(theme.light),
        dark: coloursOf(theme.dark),
      };
      if (!extended) return palette;
      return {
        ...palette,
        ...(theme.scene || !theme.saved
          ? { scene: theme.scene ?? landscape(theme, store.shownMode()).scene }
          : {}),
        ...(theme.look && { look: theme.look }),
        ...(theme.layout && { layout: theme.layout }),
        ...(theme.art && { art: theme.art }),
      };
    },
    mark() {
      const theme = of().shownTheme();
      return JSON.stringify(theme);
    },
    themeId: () => of().shownTheme().id,
    checkContrast(id) {
      const store = of();
      const theme = id ? store.get().saved.find((each) => each.id === id) : store.shownTheme();
      if (!theme) return false;
      return (["light", "dark"] as const).every((mode) => {
        const tokens = themeColors(theme[mode], mode, store.get().bubbles);
        return (
          ["--text", "--text-muted", "--text-faint", "--accent", "--warn", "--danger"].every(
            (ink) =>
              ["--bg-pane", "--bg-bubble", "--bg-raised"].every(
                (bed) => contrastOf(tokens[ink]!, tokens[bed]!) >= 4.5,
              ),
          ) && contrastOf(tokens["--bubble-user-text"]!, tokens["--bubble-user"]!) >= 4.5
        );
      });
    },
    hasWallpaper: () => !!of().shownTheme().wallpaper,
    picture() {
      const theme = of().shownTheme();
      return theme.wallpaper
        ? { id: theme.wallpaper, generated: wasGenerated(theme.id, theme.wallpaper) }
        : undefined;
    },
    async illustrationPreview(id, theme = of().shownTheme()) {
      if (theme.wallpaper !== id || !wasGenerated(theme.id, id)) throw new Error(SELECTION_CHANGED);
      const { url } = await loadWallpaper(id, theme);
      return artworkPreview(photoFile(url));
    },
    async prepareArtwork(theme, url, active, saving, source) {
      return saveWallpaper(
        url,
        {
          ...(source?.look ? { look: source.look } : {}),
          ...theme.artwork,
          ...palettesOf(theme, source),
        },
        () => {
          if (!active()) throw new Error(SELECTION_CHANGED);
          saving();
        },
      );
    },
    async wallpaper(url, active, moving) {
      const store = of();
      const revision = store.themeRevision();
      const current = store.shownTheme();
      const picture = moving
        ? await saveMoving(moving, current)
        : await saveWallpaper(url, current);
      if (!active()) return;
      if (revision !== store.themeRevision()) return { refused: SELECTION_CHANGED };
      const kept = store.saveTheme(
        {
          id: "",
          name: "My wallpaper",
          light: current.light,
          dark: current.dark,
          ...(current.scene ? { scene: current.scene } : {}),
          ...(current.look ? { look: current.look } : {}),
          designed: true,
          ...picture,
          layout: {
            frame: "full",
            shot: "close",
            effect: "none",
            aura: "none",
            motion: "slow",
            emblem: "none",
            heading: "sans",
            trim: "quiet",
            composer: "plain",
            leftFocus: 16,
            rightFocus: 84,
            heightFocus: 40,
          },
        },
        undefined,
        "wallpaper",
      );
      if ("refused" in kept) return kept;
      return {
        name: kept.theme.name,
        session: !kept.kept,
        undo: () => (store.undoKeep(kept) ? undefined : { line: SESSION_LINE }),
        live: store.savedVersion(kept.theme),
      };
    },
    source: () => of().shownTheme(),
    saveAside(theme, source, pictureContrast) {
      const kept = of().saveTheme(
        {
          ...inheritedSettings(source, theme.artwork),
          ...themeSettings(theme, "write"),
          ...theme.artwork,
          id: "",
          name: theme.name,
          designed: true,
          ...palettesOf(theme, source),
          ...(pictureContrast ? { wallpaperContrast: pictureContrast } : {}),
        },
        "gallery",
        "studio",
      );
      if ("refused" in kept) return kept;
      if (theme.artwork?.wallpaper) rememberGeneration(kept.theme.id, theme.artwork.wallpaper);
      return {
        target: kept.theme.id,
        name: kept.theme.name,
        session: !kept.kept,
        reversal: {
          name: kept.theme.name,
          undo: () => (of().undoKeep(kept, true) ? undefined : { line: SESSION_LINE }),
          live: of().savedVersion(kept.theme),
        },
      };
    },
    checkRefinement(theme, current = of().shownTheme()) {
      if (!current.wallpaper) return;
      return loadWallpaper(current.wallpaper, {
        ...current,
        ...theme.artwork,
        ...(theme.look && { look: theme.look }),
        ...palettesOf(theme, current),
      }).then(({ wallpaperContrast }) => wallpaperContrast);
    },
    designed: () => of().shownTheme().designed === true,
    extended: () => of().get().extended,
    chooseExtended: (on) => of().chooseExtended(on),
    picks: () => of().picks(),
    undoes: () => of().undoes(),
    undoPick() {
      const result = of().undoPick();
      if (typeof result !== "boolean") return { line: result.refused };
      if (!result) return { line: SESSION_LINE };
    },
    mode: () => of().shownMode(),
    revision: () => of().themeRevision(),
    subscribe: (listener) => of().subscribe(listener),
    keep(theme) {
      const store = of();
      if (theme.artwork?.wallpaper) {
        const kept = store.saveTheme(
          {
            id: "",
            name: theme.name,
            designed: true,
            light: paletteOf("light", theme.light),
            dark: paletteOf("dark", theme.dark),
            ...theme.artwork,
          },
          store.shownMode(),
          "studio",
        );
        if ("refused" in kept) return kept;
        rememberGeneration(kept.theme.id, theme.artwork.wallpaper);
        return {
          name: kept.theme.name,
          session: !kept.kept,
          undo: () => (store.undoKeep(kept, true) ? undefined : { line: SESSION_LINE }),
          live: store.savedVersion(kept.theme),
        };
      }
      const kept = store.keepDraft(theme, store.shownMode(), {
        designed: true,
        ...themeSettings(theme, "write"),
      });
      if (!kept.ok) return { refused: kept.line };
      return {
        name: kept.theme.name,
        session: !kept.kept,
        undo: () => (store.undoKeep(kept.undo, true) ? undefined : { line: SESSION_LINE }),
        live: store.savedVersion(kept.theme),
      };
    },
    refine(theme, pictureContrast) {
      const store = of();
      const side = store.shownMode();
      const show = theme.change === "art" ? "matching" : side;
      const inUse = store.shownTheme();
      const colours = {
        ...palettesOf(theme, inUse),
        ...themeSettings(theme, "write"),
      };
      if (!inUse.saved) {
        const stem = `${[...inUse.name]
          .slice(0, NAME_LIMIT - 5)
          .join("")
          .trim()} copy`;
        // A framing keeps the scene's details but replaces its light and weather.
        const original = landscape(inUse, side);
        const sameScene =
          !theme.artwork && !colours.art && !colours.wallpaper && colours.scene === original.scene;
        const kept = store.saveTheme(
          {
            id: "",
            name: store.uniqueName(stem),
            ...colours,
            // With its look, a side whose colours stay the same keeps the original's painting.
            ...(sameScene && { seed: original.seed, look: colours.look ?? DEFAULT_LOOK }),
            ...(sameScene && !colours.layout && inUse.alive && { alive: inUse.alive }),
            ...theme.artwork,
            designed: true,
          },
          show,
          "studio",
        );
        if ("refused" in kept) return kept;
        if (theme.artwork?.wallpaper) rememberGeneration(kept.theme.id, theme.artwork.wallpaper);
        return {
          name: kept.theme.name,
          copied: true,
          session: !kept.kept,
          undo: () => (store.undoKeep(kept) ? undefined : { line: SESSION_LINE }),
          live: store.savedVersion(kept.theme),
        };
      }
      const earlier = {
        id: inUse.id,
        name: inUse.name,
        light: inUse.light,
        dark: inUse.dark,
        ...themeSettings(inUse, "read"),
      };
      const kept = store.saveTheme(
        {
          id: earlier.id,
          name: earlier.name,
          ...inheritedSettings(earlier, theme.artwork),
          ...colours,
          ...theme.artwork,
          ...(pictureContrast ? { wallpaperContrast: pictureContrast } : {}),
        },
        show,
        "studio",
      );
      if ("refused" in kept) return kept;
      if (theme.artwork?.wallpaper) rememberGeneration(kept.theme.id, theme.artwork.wallpaper);
      return {
        name: kept.theme.name,
        copied: false,
        session: !kept.kept,
        undo() {
          const restored = store.saveTheme(earlier, side, "restore");
          if ("refused" in restored) return { line: restored.refused };
          if (!store.putBack(kept.before) || !restored.kept) return { line: SESSION_LINE };
        },
        live: store.savedVersion(kept.theme),
      };
    },
  };
}
