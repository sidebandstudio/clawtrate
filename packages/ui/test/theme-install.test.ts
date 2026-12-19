// Installing an imported theme: saved as a new theme with both sides and put in use, writing
// nothing about Extended, and Undo taking the theme away and putting back what was in use before.
import { describe, expect, it } from "vitest";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { savedRecord, themeFileText } from "../src/appearance/theme-file.ts";
import { DEFAULT_LOOK } from "../src/appearance/theme-settings.ts";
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
  it("saves one theme with both sides, puts it in use and leaves the Extended choice as it was", () => {
    for (const choice of [null, true, false] as const) {
      const start = choice === null ? {} : { extended: choice ? "on" : "off" };
      const { store } = device(start);
      expect(store.get().extendedChoice).toBe(choice);
      const kept = store.saveTheme(imported(), "dark");
      if ("refused" in kept) throw new Error(kept.refused);
      const now = store.get();
      expect(now.saved.map((theme) => theme.id)).toEqual([kept.theme.id]);
      expect(now).toMatchObject({ light: kept.theme.id, dark: kept.theme.id });
      expect(kept.theme.dark.tokens).toEqual({ "--code-keyword": "#ff9ac1" });
      expect(now.extendedChoice).toBe(choice);
    }
  });

  it("Undo takes the theme away and puts back the selection", () => {
    const { store } = device({ themes: JSON.stringify({ dark: "grove", light: "ocean" }) });
    const before = store.get();
    const kept = store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    expect(store.uninstallTheme(kept)).toBe(true);
    expect(store.get()).toMatchObject({
      saved: [],
      mode: before.mode,
      light: "ocean",
      dark: "grove",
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
    const kept = store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    store.deleteTheme(mine.id);
    store.uninstallTheme(kept);
    expect(store.get()).toMatchObject({ saved: [], light: "clawtrate", dark: "clawtrate" });
  });

  it("never takes another theme's name", () => {
    const { store } = device();
    const names = ["Harbour", "Harbour", "Harbour"].map((name) => {
      const kept = store.saveTheme(imported(name), "dark");
      if ("refused" in kept) throw new Error(kept.refused);
      return kept.theme.name;
    });
    expect(names).toEqual(["Harbour", "Harbour 2", "Harbour 3"]);
  });
});

/** Two windows of the app on one device: each reads what the other wrote, heard by its event. */
function twoWindows() {
  const storage = new Map<string, string>();
  const make = () => {
    const listeners = new Set<(key: string | null) => void>();
    const host: AppearanceHost = {
      read: (key) => storage.get(key) ?? null,
      write: (key, value) => {
        if (value === null) storage.delete(key);
        else storage.set(key, value);
        for (const other of windows) if (other.listeners !== listeners) other.heard.push(key);
      },
      onStored: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      search: () => "",
      systemLight: () => false,
      onSystemChange: () => () => {},
      root: () => ({ dataset: {}, style: { setProperty: () => {}, removeProperty: () => {} } }),
    };
    const store = createAppearanceStore(host);
    store.start();
    const me = { store, listeners, heard: [] as string[] };
    windows.push(me);
    return me;
  };
  const windows: Array<{ listeners: Set<(key: string | null) => void>; heard: string[] }> = [];
  const here = make();
  const there = make();
  /** The storage events a window has waiting, heard. */
  const deliver = (to: typeof here) => {
    for (const key of to.heard.splice(0)) for (const listener of to.listeners) listener(key);
  };
  return { here, there, deliver };
}

describe("#3497: Undo of an install, only until something follows it", () => {
  const install = (store: ReturnType<typeof device>["store"]) => {
    const kept = store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    return { kept, ...store.installUndo(kept) };
  };

  it("undoes the install while nothing has followed, and only once", () => {
    const { store } = device({ themes: JSON.stringify({ dark: "grove", light: "ocean" }) });
    const { live, undo } = install(store);
    expect(live()).toBe(true);
    expect(undo()).toBe(true);
    expect(store.get()).toMatchObject({ saved: [], light: "ocean", dark: "grove" });
    expect(live()).toBe(false);
    expect(undo()).toBe(false);
  });

  for (const [what, follow] of [
    ["a later mode", (store) => store.chooseMode("light")],
    ["a later theme from the gallery or the palette", (store) => store.chooseTheme("iris")],
    [
      "a later edit of the installed theme",
      (store, kept) => store.saveTheme({ ...kept.theme, name: "Harbour night" }, "dark"),
    ],
    [
      "an Adjust of the installed theme",
      (store, kept) =>
        store.saveTheme(
          { ...kept.theme, dark: { ...kept.theme.dark, canvas: "#000000" } },
          "dark",
          "adjust",
        ),
    ],
  ] as const satisfies ReadonlyArray<
    readonly [
      string,
      (store: ReturnType<typeof device>["store"], kept: { theme: Theme }) => unknown,
    ]
  >) {
    it(`expires after ${what}, and a late press changes nothing`, () => {
      const { store } = device({ themes: JSON.stringify({ dark: "grove", light: "ocean" }) });
      const { kept, live, undo } = install(store);
      follow(store, kept);
      const after = JSON.stringify(store.get());
      expect(live()).toBe(false);
      expect(undo()).toBe(false);
      expect(JSON.stringify(store.get())).toBe(after);
    });
  }

  it("expires after another window picks a theme, a mode or edits the theme, heard or not", () => {
    for (const follow of [
      (store: ReturnType<typeof device>["store"]) => store.chooseTheme("iris"),
      (store: ReturnType<typeof device>["store"]) => store.chooseMode("light"),
      (store: ReturnType<typeof device>["store"], id: string) => {
        const theme = store.get().saved.find((each) => each.id === id)!;
        store.saveTheme({ ...theme, name: "Harbour night" }, "dark");
      },
    ]) {
      const { here, there, deliver } = twoWindows();
      const { kept, live, undo } = install(here.store);
      deliver(there);
      follow(there.store, kept.theme.id);
      // Not heard yet: the guard reads what the other window wrote before it answers.
      expect(live()).toBe(false);
      deliver(here);
      const after = JSON.stringify(here.store.get());
      expect(undo()).toBe(false);
      expect(JSON.stringify(here.store.get())).toBe(after);
    }
  });

  it("#3497: checking whether to show Undo leaves a pending save to the storage event", () => {
    const { here, there, deliver } = twoWindows();
    const { kept, live, undo } = install(here.store);
    deliver(there);
    there.store.chooseTheme("iris");
    let notified = 0;
    here.store.subscribe(() => notified++);
    // A notice renders before this window hears the other window's choice.
    expect(live()).toBe(false);
    expect(notified).toBe(0);
    expect(here.store.get().dark).toBe(kept.theme.id);
    // A click on the old button must still catch up and leave the new choice alone.
    expect(undo()).toBe(false);
    expect(here.store.get().dark).toBe("iris");
    expect(notified).toBe(1);
    deliver(here);
    expect(notified).toBe(1);
  });

  it("#3497: Undo never takes away an edit made between the install and its notice", () => {
    const { here, there, deliver } = twoWindows();
    const kept = here.store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    deliver(there);
    there.store.saveTheme({ ...kept.theme, name: "Harbour night" }, "dark");
    const { live, undo } = here.store.installUndo(kept);
    expect(live()).toBe(false);
    expect(undo()).toBe(false);
    expect(here.store.shownTheme().name).toBe("Harbour night");
    deliver(there);
    expect(there.store.shownTheme().name).toBe("Harbour night");
  });

  it("stays expired after another window switches away and back to where it started", () => {
    const { here, there, deliver } = twoWindows();
    const { kept, live, undo } = install(here.store);
    deliver(there);
    there.store.chooseTheme("iris");
    there.store.chooseTheme(kept.theme.id);
    deliver(here);
    expect(here.store.get()).toMatchObject({ light: kept.theme.id, dark: kept.theme.id });
    expect(live()).toBe(false);
    expect(undo()).toBe(false);
    expect(here.store.get().saved.map((theme) => theme.id)).toEqual([kept.theme.id]);
  });
});

describe("#3497: an installed theme's Code rows travel with it", () => {
  it("through Duplicate, Edit theme and its copy, Adjust, and export then import", () => {
    const { store } = device({ extended: "on" });
    const kept = store.saveTheme(imported(), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    const code = kept.theme.dark.tokens;
    expect(code).toEqual({ "--code-keyword": "#ff9ac1" });
    // Duplicate.
    const copy = store.duplicateTheme(kept.theme.id);
    if (!copy || "refused" in copy) throw new Error("not duplicated");
    expect(copy.dark.tokens).toEqual(code);
    // Edit theme, saved in place and saved as a copy: a saved theme's card offers Edit theme,
    // and a copy is the same palettes under a new id and name.
    const edited = store.saveTheme({ ...kept.theme, name: "Harbour night" }, "dark");
    if ("refused" in edited) throw new Error(edited.refused);
    expect(edited.theme.dark.tokens).toEqual(code);
    const asCopy = store.saveTheme({ ...kept.theme, id: "", name: "Harbour copy" }, "dark");
    if ("refused" in asCopy) throw new Error(asCopy.refused);
    expect(asCopy.theme.dark.tokens).toEqual(code);
    // Adjust, on the theme in use.
    store.chooseTheme(kept.theme.id);
    const adjusted = store.adjustTheme({ ...DEFAULT_LOOK, shape: "soft" }, store.themeRevision());
    if ("refused" in adjusted) throw new Error(adjusted.refused);
    expect(adjusted.theme.id).toBe(kept.theme.id);
    expect(adjusted.theme.dark.tokens).toEqual(code);
    // Export, then import again.
    const back = store.importTheme(themeFileText(adjusted.theme, "dark"));
    if (!back.ok) throw new Error(back.line);
    expect(back.theme.dark.tokens).toEqual(code);
    expect(back.theme.light.tokens).toBeUndefined();
  });
});
