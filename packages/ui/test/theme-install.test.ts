// Installing an imported theme: saved as a new theme with both sides and put in use, Extended left
// as it was, and Undo taking the theme away and putting back what was in use before.
import { describe, expect, it } from "vitest";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { savedRecord } from "../src/appearance/theme-file.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

function device(start: Record<string, string> = {}) {
  const storage = new Map(Object.entries(start));
  const host: AppearanceHost = {
    read: (key) => storage.get(key) ?? null,
    write: (key, value) => {
      if (value === null) storage.delete(key);
      else storage.set(key, value);
    },
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => ({
      dataset: {},
      style: { setProperty: () => {}, removeProperty: () => {} },
    }),
  };
  const store = createAppearanceStore(host);
  store.start();
  return { store, storage };
}

const iris = THEMES.find((theme) => theme.id === "iris")!;
const imported = (name = "Harbour"): Omit<Theme, "saved"> => ({
  id: "",
  name,
  light: iris.light,
  dark: { ...iris.dark, tokens: { "--code-keyword": "#ff9ac1" } },
});

describe("#3487: installing an imported theme", () => {
  it("saves one theme with both sides, puts it in use and leaves Extended as it was", () => {
    for (const choice of [null, true, false] as const) {
      const start = choice === null ? {} : { extended: choice ? "on" : "off" };
      const { store } = device(start);
      const before = store.get().extended;
      const kept = store.saveTheme(imported(), "dark", "import");
      if ("refused" in kept) throw new Error(kept.refused);
      const now = store.get();
      expect(now.saved.map((theme) => theme.id)).toEqual([kept.theme.id]);
      expect(now).toMatchObject({ light: kept.theme.id, dark: kept.theme.id, extended: before });
      expect(kept.theme.dark.tokens).toEqual({ "--code-keyword": "#ff9ac1" });
      expect(kept.extendedChoice).toBe(choice);
    }
  });

  it("Undo takes the theme away and puts back the selection and the Extended choice", () => {
    const { store } = device({ themes: JSON.stringify({ dark: "grove", light: "ocean" }) });
    const before = store.get();
    const kept = store.saveTheme(imported(), "dark", "import");
    if ("refused" in kept) throw new Error(kept.refused);
    expect(store.uninstallTheme(kept)).toBe(true);
    expect(store.get()).toMatchObject({
      saved: [],
      mode: before.mode,
      light: "ocean",
      dark: "grove",
      extendedChoice: before.extendedChoice,
      extended: before.extended,
    });
    // Twice is the same as once.
    expect(store.uninstallTheme(kept)).toBe(true);
    expect(store.get().saved).toEqual([]);
  });

  it("Undo gives way to the default for a theme in use before that has gone since", () => {
    const mine = { ...iris, id: "custom-0123456789abcdef", name: "Mine", saved: true as const };
    const { store } = device({
      "saved-themes": JSON.stringify([savedRecord(mine)]),
      themes: JSON.stringify({ dark: mine.id, light: mine.id }),
    });
    const kept = store.saveTheme(imported(), "dark", "import");
    if ("refused" in kept) throw new Error(kept.refused);
    store.deleteTheme(mine.id);
    store.uninstallTheme(kept);
    expect(store.get()).toMatchObject({ saved: [], light: "clawtrate", dark: "clawtrate" });
  });

  it("never takes another theme's name", () => {
    const { store } = device();
    const names = ["Harbour", "Harbour", "Harbour"].map((name) => {
      const kept = store.saveTheme(imported(name), "dark", "import");
      if ("refused" in kept) throw new Error(kept.refused);
      return kept.theme.name;
    });
    expect(names).toEqual(["Harbour", "Harbour 2", "Harbour 3"]);
  });

  it("a theme picked from the gallery, or saved another way, turns Extended on as it does today", () => {
    const picked = device();
    expect(picked.store.get().extended).toBe(false);
    picked.store.chooseTheme("iris");
    expect(picked.store.get()).toMatchObject({ extendedChoice: null, extended: true });
    const saved = device();
    const kept = saved.store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    expect(saved.store.get()).toMatchObject({ extendedChoice: null, extended: true });
    expect(kept.extendedChoice).toBeUndefined();
  });
});
