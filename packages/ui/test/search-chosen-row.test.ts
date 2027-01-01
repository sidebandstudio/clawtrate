// The search result that Return opens keeps a mark when a theme leaves the selected fill unseen.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contrastOf } from "../src/appearance/colour.ts";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { savedRecord } from "../src/appearance/theme-file.ts";
import { themeColors, type TokenName } from "../src/appearance/theme-overrides.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

const css = readFileSync(new URL("../src/search/search.css", import.meta.url), "utf8");
const iris = THEMES.find((theme) => theme.id === "iris")!;
const ID = "custom-c0dec0dec0dec0de";

/** What the page's root says of the menu fill, with `theme` in use. */
function menuFill(theme: Theme, side: "dark" | "light", key = "selectedFill") {
  const kept: Record<string, string> = {
    theme: side,
    themes: JSON.stringify({ dark: theme.id, light: theme.id }),
    ...(theme.saved && { "saved-themes": JSON.stringify([savedRecord(theme)]) }),
  };
  const dataset: Record<string, string | undefined> = {};
  const host: AppearanceHost = {
    read: (key) => kept[key] ?? null,
    write: () => {},
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => ({ dataset, style: { setProperty: () => {}, removeProperty: () => {} } }),
  };
  createAppearanceStore(host).start();
  expect(dataset.palette).toBe(theme.id);
  return dataset[key];
}

const own = (tokens: Partial<Record<TokenName, string>>): Theme => ({
  ...iris,
  id: ID,
  name: "Harbour",
  saved: true,
  dark: { ...iris.dark, tokens },
  light: { ...iris.light, tokens },
});

it.each(["dark", "light"] as const)(
  "#7410: a %s theme's selected fill that can't be seen is marked on the page",
  (side) => {
    expect(menuFill(own({ "--bg-selected": "#ffffff00" }), side)).toBe("unseen");
    // The menu's own color hides the fill as well as no color does.
    const menu = side === "dark" ? "#202020" : "#f4f4f4";
    expect(menuFill(own({ "--bg-raised": menu, "--bg-selected": menu }), side)).toBe("unseen");
    for (const theme of THEMES) expect(menuFill(theme, side), theme.id).toBeUndefined();
  },
);

it("#7410: the chosen search result has an outline when the selected fill can't be seen", () => {
  const chosen =
    /\n:root\[data-selected-fill="unseen"\] \.s-row\[aria-selected="true"\] \{([^}]*)\}/.exec(css);
  expect(chosen?.[1]).toMatch(/outline: 2px solid var\(--accent-line\);/);
  // Inside the row: the list scrolls and would cut it off.
  expect(chosen?.[1]).toMatch(/outline-offset: -2px;/);
});

it("#9099: the chosen composer row has an inset outline when the hover fill disappears", () => {
  for (const side of ["dark", "light"] as const) {
    expect(menuFill(own({ "--bg-hover": "#ffffff00" }), side, "hoverFill")).toBe("unseen");
    for (const theme of THEMES) {
      expect(menuFill(theme, side, "hoverFill"), theme.id).toBeUndefined();
      const t = themeColors(
        { ...theme[side], tokens: { "--bg-hover": "#ffffff00" } },
        side,
        "accent",
      );
      expect(contrastOf(t["--accent-line"]!, t["--bg-raised"]!), theme.id).toBeGreaterThanOrEqual(
        3,
      );
    }
  }
  const composer = readFileSync(new URL("../src/styles/conversation.css", import.meta.url), "utf8");
  expect(composer)
    .toContain(`:root[data-hover-fill="unseen"] .composer-menu-row[aria-selected="true"] {
  outline: 2px solid var(--accent-line);
  outline-offset: -2px;`);
});
