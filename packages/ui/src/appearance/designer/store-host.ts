// The theme designer's host on the window's appearance store: a new theme is the store's own keep
// (`keepDraft`), and a refinement is saved over the theme in use as Edit theme saves it, or over a
// copy of a built-in theme, made first as Customize a copy makes one. Nothing is stored here.

import { contrastOf, paletteFrom, type Mode } from "../colour.ts";
import { appearanceStore, coloursOf, SESSION_LINE, type AppearanceStore } from "../store.ts";
import { themeTokens } from "../paint.ts";
import { artworkPreview } from "./picture.ts";
import { wasGenerated, rememberGeneration } from "./image-plan.ts";
import { themeSettings } from "../theme-settings.ts";
import { loadWallpaper, saveWallpaper, photoFile } from "../wallpaper.ts";
import { SELECTION_CHANGED } from "./session.ts";
import { NAME_LIMIT } from "../theme-file.ts";
import type { ThemeColours, ThemeDesignerHost } from "./host.ts";

/** Six colours as a palette, as the store makes one from a theme's six. */
const paletteOf = (side: Mode, six: ThemeColours) =>
  paletteFrom(side, {
    canvas: six.background,
    sidebar: six.sidebar,
    accent: six.accent,
    message: six.messages,
    text: six.text,
    second: six.secondary,
  });

/** The host on `given`, or on the window's store, which is asked for only when it is used. */
export function storeHost(given?: AppearanceStore): ThemeDesignerHost {
  const of = () => given ?? appearanceStore();
  return {
    current() {
      const theme = of().shownTheme();
      return { name: theme.name, light: coloursOf(theme.light), dark: coloursOf(theme.dark) };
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
        const tokens = themeTokens(theme[mode], mode, store.get().bubbles);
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
    async illustrationPreview(id) {
      const theme = of().shownTheme();
      if (theme.wallpaper !== id || !wasGenerated(theme.id, id)) throw new Error(SELECTION_CHANGED);
      const { url } = await loadWallpaper(id, theme);
      return artworkPreview(photoFile(url));
    },
    async prepareArtwork(theme, url, active, saving) {
      return saveWallpaper(
        url,
        {
          ...(of().shownTheme().look && !theme.artwork?.look
            ? { look: of().shownTheme().look! }
            : {}),
          ...theme.artwork,
          light: paletteOf("light", theme.light),
          dark: paletteOf("dark", theme.dark),
        },
        () => {
          if (!active()) throw new Error(SELECTION_CHANGED);
          saving();
        },
      );
    },
    async wallpaper(url, active) {
      const store = of();
      const revision = store.themeRevision();
      const current = store.shownTheme();
      const picture = await saveWallpaper(url, current);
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
          ...source,
          ...theme.artwork,
          id: "",
          name: theme.name,
          designed: true,
          light: paletteOf("light", theme.light),
          dark: paletteOf("dark", theme.dark),
          ...(pictureContrast ? { wallpaperContrast: pictureContrast } : {}),
        },
        "gallery",
        "studio",
      );
      if ("refused" in kept) return kept;
      if (theme.artwork?.wallpaper) rememberGeneration(kept.theme.id, theme.artwork.wallpaper);
      return { target: kept.theme.id, name: kept.theme.name, session: !kept.kept };
    },
    checkRefinement(theme, current = of().shownTheme()) {
      if (!current.wallpaper) return;
      return loadWallpaper(current.wallpaper, {
        ...current,
        ...theme.artwork,
        light: paletteOf("light", theme.light),
        dark: paletteOf("dark", theme.dark),
      }).then(({ wallpaperContrast }) => wallpaperContrast);
    },
    designed: () => of().shownTheme().designed === true,
    extended: () => of().get().extended,
    chooseExtended: (on) => of().chooseExtended(on),
    picks: () => of().picks(),
    backTo: () => of().backTo(),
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
      const kept = store.keepDraft(theme, store.shownMode(), { designed: true });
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
      const inUse = store.shownTheme();
      const colours = {
        light: paletteOf("light", theme.light),
        dark: paletteOf("dark", theme.dark),
      };
      if (!inUse.saved) {
        const stem = `${[...inUse.name]
          .slice(0, NAME_LIMIT - 5)
          .join("")
          .trim()} copy`;
        const kept = store.saveTheme(
          { id: "", name: store.uniqueName(stem), ...colours, ...theme.artwork, designed: true },
          side,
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
          ...earlier,
          ...colours,
          ...theme.artwork,
          ...(pictureContrast ? { wallpaperContrast: pictureContrast } : {}),
        },
        side,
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
