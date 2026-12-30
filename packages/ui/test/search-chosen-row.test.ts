// The search result that Return opens keeps a mark when a theme leaves the selected fill unseen.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { savedRecord } from "../src/appearance/theme-file.ts";
import type { TokenName } from "../src/appearance/theme-overrides.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

const css = readFileSync(new URL("../src/search/search.css", import.meta.url), "utf8");
const iris = THEMES.find((theme) => theme.id === "iris")!;
const ID = "custom-c0dec0dec0dec0de";

/** What the page's root says of the selected fill, with `theme` in use. */
function selectedFill(theme: Theme, side: "dark" | "light") {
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
  return dataset.selectedFill;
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
    expect(selectedFill(own({ "--bg-selected": "#ffffff00" }), side)).toBe("unseen");
    // The menu's own color hides the fill as well as no color does.
    const menu = side === "dark" ? "#202020" : "#f4f4f4";
    expect(selectedFill(own({ "--bg-raised": menu, "--bg-selected": menu }), side)).toBe("unseen");
    for (const theme of THEMES) expect(selectedFill(theme, side), theme.id).toBeUndefined();
  },
);

it("#7410: the chosen search result has an outline when the selected fill can't be seen", () => {
  const chosen =
    /\n:root\[data-selected-fill="unseen"\] \.s-row\[aria-selected="true"\] \{([^}]*)\}/.exec(css);
  expect(chosen?.[1]).toMatch(/outline: 2px solid var\(--accent-line\);/);
  // Inside the row: the list scrolls and would cut it off.
  expect(chosen?.[1]).toMatch(/outline-offset: -2px;/);
});
