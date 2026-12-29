// Settings › Appearance's store: a choice repaints the page and is kept on this device, "system"
// follows the computer, an unknown saved theme falls back to the default, and importing the module
// touches nothing.
import { describe, expect, it, vi } from "vitest";
import { contrastOf, mix } from "../src/appearance/colour.ts";
import {
  createAppearanceStore,
  SWITCHING_CLASS,
  SWITCHING_MS,
  type AppearanceHost,
} from "../src/appearance/store.ts";
import { savedRecord, themeFileText } from "../src/appearance/theme-file.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";

function device(start: Record<string, string> = {}) {
  const storage = new Map(Object.entries(start));
  return {
    storage,
    host(options: { search?: string; systemLight?: boolean } = {}) {
      let systemLight = options.systemLight ?? false;
      const systemListeners = new Set<() => void>();
      const dataset: Record<string, string | undefined> = {};
      const style = new Map<string, string>();
      const host: AppearanceHost = {
        read: (key) => storage.get(key) ?? null,
        write: (key, value) => {
          if (value === null) storage.delete(key);
          else storage.set(key, value);
        },
        search: () => options.search ?? "",
        systemLight: () => systemLight,
        onSystemChange(listener) {
          systemListeners.add(listener);
          return () => systemListeners.delete(listener);
        },
        root: () => ({
          dataset,
          style: {
            setProperty: (name, value) => void style.set(name, value),
            removeProperty: (name) => void style.delete(name),
          },
        }),
      };
      return {
        host,
        dataset,
        style,
        setSystem(light: boolean) {
          systemLight = light;
          for (const listener of systemListeners) listener();
        },
        systemListeners,
      };
    },
  };
}

describe("the appearance store", () => {
  it("opens dark on the app's own colours when nothing was chosen", () => {
    const page = device().host();
    const store = createAppearanceStore(page.host);
    store.start();
    expect(store.get()).toEqual({
      mode: "dark",
      light: "clawtrate",
      dark: "clawtrate",
      extended: false,
      extendedChoice: null,
      bubbles: "accent",
      sidebarPictures: "medium",
      saved: [],
    });
    expect(page.dataset).toMatchObject({ theme: "dark", palette: "clawtrate" });
    expect(page.style.size).toBe(0);
  });

  it("follows the gallery theme while Extended is unset, including a restart and Undo", () => {
    const here = device({ panel: "closed" });
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    for (const theme of THEMES) {
      store.chooseTheme(theme.id);
      const enabled = theme.id !== "clawtrate";
      expect(store.get().extended).toBe(enabled);
      expect(createAppearanceStore(here.host().host).get().extended).toBe(enabled);
      expect(here.storage.has("extended")).toBe(false);
    }
    store.chooseTheme("clawtrate");
    expect(page.dataset.lookFont).toBeUndefined();
    store.undoPick();
    expect(store.get().extended).toBe(true);
    store.chooseMode("light");
    store.chooseBubbles("neutral");
    expect(here.storage.has("extended")).toBe(false);
  });

  it("resolves an unset switch on the current side when the system changes", () => {
    const here = device({ theme: "system", themes: JSON.stringify({ light: "ocean" }) });
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    expect(store.get().extended).toBe(false);
    page.setSystem(true);
    expect(store.get().extended).toBe(true);
    expect(page.dataset.lookFont).toBeDefined();
    page.setSystem(false);
    expect(store.get().extended).toBe(false);
    expect(page.dataset.lookFont).toBeUndefined();
    expect(here.storage.has("extended")).toBe(false);
  });

  it("keeps explicit on and off across gallery picks, restarts and both directions of Undo", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    store.chooseExtended(true);
    store.chooseTheme("iris");
    store.chooseTheme("clawtrate");
    expect(here.storage.get("extended")).toBe("on");
    expect(createAppearanceStore(here.host().host).get().extended).toBe(true);
    store.chooseExtended(false);
    store.chooseTheme("iris");
    expect(here.storage.get("extended")).toBe("off");
    expect(createAppearanceStore(here.host().host).get().extended).toBe(false);
    store.undoPick();
    store.undoPick();
    expect(here.storage.get("extended")).toBe("on");
    store.undoPick();
    store.undoPick();
    const toggle = store.picks()[0]!;
    store.undoPick();
    expect(here.storage.has("extended")).toBe(false);
    expect(store.get().extended).toBe(false);
    store.restorePick(toggle);
    expect(here.storage.get("extended")).toBe("on");
    expect(store.get().extended).toBe(true);
  });

  it("checks a new Studio theme with a picture before selecting it from plain Clawtrate", () => {
    const here = device();
    const { host } = here.host();
    const store = createAppearanceStore(host);
    host.checkScene = vi.fn(() => "Unreadable");
    const kept = store.saveTheme(
      { ...THEMES[0]!, id: "", name: "Hill", scene: "pines" },
      "dark",
      "studio",
    );
    expect(kept).toEqual({ refused: "Unreadable" });
    expect(store.get().saved).toEqual([]);
    expect(here.storage.has("extended")).toBe(false);
  });

  it("#3557: keeps a colors-only Studio theme from plain Clawtrate with no picture to check", () => {
    const here = device();
    const { host } = here.host();
    const store = createAppearanceStore(host);
    host.checkScene = vi.fn(() => "Unreadable");
    const kept = store.saveTheme({ ...THEMES[0]!, id: "", name: "Hill" }, "dark", "studio");
    expect(kept).toMatchObject({ theme: { name: "Hill" } });
    expect(host.checkScene).not.toHaveBeenCalled();
    expect(store.shownTheme().name).toBe("Hill");
    expect(store.get().extended).toBe(false);
    expect(here.storage.has("extended")).toBe(false);
  });

  it("keeps the sidebar picture size on this device", () => {
    const here = device();
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    expect(store.chooseSidebarPictures("large")).toBe(true);
    expect(page.dataset.sidebarPictures).toBe("large");
    expect(createAppearanceStore(here.host().host).get().sidebarPictures).toBe("large");
  });

  it("retries a sidebar picture size that storage refused, then leaves it saved", () => {
    const here = device();
    const { host } = here.host();
    const write = vi.spyOn(host, "write").mockImplementationOnce(() => {});
    const store = createAppearanceStore(host);
    expect(store.chooseSidebarPictures("large")).toBe(false);
    expect(store.get().sidebarPictures).toBe("large");
    expect(store.chooseSidebarPictures("large")).toBe(true);
    expect(createAppearanceStore(here.host().host).get().sidebarPictures).toBe("large");
    write.mockClear();
    expect(store.chooseSidebarPictures("large")).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("repaints at once for a chosen theme, and keeps it across a restart", () => {
    const here = device();
    const first = here.host();
    const store = createAppearanceStore(first.host);
    store.start();
    let heard = 0;
    store.subscribe(() => (heard += 1));
    store.chooseTheme("ocean");
    expect(heard).toBe(1);
    expect(first.dataset.palette).toBe("ocean");
    expect(first.style.get("--bg")).toMatch(/^#[0-9a-f]{6}$/);
    expect(first.style.get("--bg")).not.toBe("#101112");
    expect(store.background()).toBe(first.style.get("--bg"));

    // The window opens again on the same device.
    const again = here.host();
    const restarted = createAppearanceStore(again.host);
    restarted.start();
    expect(restarted.get()).toMatchObject({ light: "ocean", dark: "ocean", mode: "dark" });
    expect(again.dataset.palette).toBe("ocean");
    expect(again.style.get("--bg")).toBe(first.style.get("--bg"));
    // The first frame's colours are kept for both appearances.
    const paint = JSON.parse(here.storage.get("paint")!);
    expect(paint.dark["--bg"]).toBe(first.style.get("--bg"));
    expect(paint.light["--bg"]).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("goes back to the stylesheet's colours, and forgets the paint, for the default theme", () => {
    const here = device();
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    store.chooseTheme("ember");
    store.chooseTheme("clawtrate");
    expect(page.style.size).toBe(0);
    expect(here.storage.has("paint")).toBe(false);
    expect(here.storage.has("themes")).toBe(false);
  });

  it("follows the computer with System, and stops listening to nothing else", () => {
    const page = device().host({ systemLight: false });
    const store = createAppearanceStore(page.host);
    store.start();
    store.start();
    expect(page.systemListeners.size).toBe(1);
    store.chooseTheme("grove");
    store.chooseMode("system");
    expect(store.shownMode()).toBe("dark");
    const dark = page.style.get("--bg");
    page.setSystem(true);
    expect(store.shownMode()).toBe("light");
    expect(page.dataset.theme).toBe("system");
    expect(page.style.get("--bg")).not.toBe(dark);
    // Out of System, the computer's changes no longer repaint.
    store.chooseMode("dark");
    const now = page.style.get("--bg");
    page.setSystem(false);
    page.setSystem(true);
    expect(page.style.get("--bg")).toBe(now);
  });

  it("with System, a theme can be chosen for one appearance", () => {
    const page = device().host({ systemLight: true });
    const store = createAppearanceStore(page.host);
    store.start();
    store.chooseMode("system");
    store.chooseTheme("iris", "dark");
    expect(store.get()).toMatchObject({ mode: "system", light: "clawtrate", dark: "iris" });
    store.chooseTheme("lagoon", "light");
    expect(store.get()).toMatchObject({ mode: "system", light: "lagoon", dark: "iris" });
    expect(page.dataset.palette).toBe("lagoon");
  });

  it("outside System, a theme's light or dark circle shows that appearance", () => {
    const store = createAppearanceStore(device().host().host);
    store.chooseTheme("solstice", "light");
    expect(store.get()).toMatchObject({ mode: "light", light: "solstice", dark: "clawtrate" });
  });

  it("falls back safely from a theme it doesn't know or storage it can't read", () => {
    const unknown = createAppearanceStore(
      device({ themes: JSON.stringify({ light: "sepia", dark: "ocean" }), theme: "purple" }).host()
        .host,
    );
    expect(unknown.get()).toMatchObject({ mode: "dark", light: "clawtrate", dark: "ocean" });
    const garbled = createAppearanceStore(device({ themes: "{not json" }).host().host);
    expect(garbled.get()).toMatchObject({ light: "clawtrate", dark: "clawtrate" });
    expect(() => garbled.chooseTheme("no-such-theme")).not.toThrow();
    expect(garbled.get().dark).toBe("clawtrate");
  });

  it("lets the address set the mode and your messages without changing what was saved", () => {
    const here = device({ theme: "light" });
    const store = createAppearanceStore(
      here.host({ search: "?scene=main&theme=dark&bubbles=neutral" }).host,
    );
    expect(store.get()).toMatchObject({ mode: "dark", bubbles: "neutral" });
    expect(here.storage.get("theme")).toBe("light");
  });

  it("paints your messages neutral, over a theme too", () => {
    const here = device();
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    store.chooseBubbles("neutral");
    expect(page.dataset.bubbles).toBe("neutral");
    expect(here.storage.get("bubbles")).toBe("neutral");
    store.chooseTheme("orchid");
    expect(page.style.get("--bubble-user")).toBe(page.style.get("--bg-inverse"));
    store.chooseBubbles("accent");
    expect(page.dataset.bubbles).toBeUndefined();
    expect(here.storage.has("bubbles")).toBe(false);
  });

  it("tells the window its background once for each change", () => {
    const page = device().host();
    const store = createAppearanceStore(page.host);
    const heard: string[] = [];
    store.onBackground((color) => heard.push(color));
    store.start();
    store.chooseBubbles("neutral");
    store.chooseTheme("graphite");
    expect(heard[0]).toBe("#101112");
    expect(heard).toHaveLength(2);
    expect(heard[1]).toBe(page.style.get("--bg"));
  });

  it("fades a visible switch for a moment, restarted by another, and never at launch", () => {
    vi.useFakeTimers();
    try {
      const page = device().host();
      const classes = new Set<string>();
      let still = false;
      const root = page.host.root()!;
      const store = createAppearanceStore({
        ...page.host,
        stillMotion: () => still,
        root: () => ({
          ...root,
          classList: {
            add: (name) => void classes.add(name),
            remove: (name) => classes.delete(name),
          },
        }),
      });
      const switching = () => classes.has(SWITCHING_CLASS);
      store.start();
      expect(switching()).toBe(false);
      store.chooseTheme("clawtrate");
      store.chooseSidebarPictures("small");
      store.previewTheme(THEMES.find((theme) => theme.id === "ocean")!);
      store.previewTheme(null);
      expect(switching()).toBe(false);

      // A theme, then a mode inside its window: the window starts again, and so does the header's
      // fade, under the other mark.
      const header = () => page.dataset.themeSwitch;
      store.chooseTheme("downtown");
      expect(switching()).toBe(true);
      expect(header()).toBe("a");
      vi.advanceTimersByTime(SWITCHING_MS - 1);
      store.chooseMode("light");
      expect(header()).toBe("b");
      vi.advanceTimersByTime(SWITCHING_MS - 1);
      expect(switching()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(switching()).toBe(false);
      expect(header()).toBeUndefined();

      // Your messages' colour fades the colours only; a copy of the theme in use, its header only.
      store.chooseBubbles("neutral");
      expect([switching(), header()]).toEqual([true, undefined]);
      vi.advanceTimersByTime(SWITCHING_MS);
      expect(store.duplicateTheme("downtown")).toMatchObject({ name: "Downtown copy" });
      expect(store.shownTheme().name).toBe("Downtown copy");
      expect([switching(), header()]).toEqual([false, "a"]);
      vi.advanceTimersByTime(SWITCHING_MS);
      expect([switching(), header()]).toEqual([false, undefined]);

      still = true;
      store.chooseTheme("iris");
      expect(switching()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing when its module is imported", async () => {
    const touched: string[] = [];
    const watch = (name: string) =>
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          touched.push(name);
          return undefined;
        },
      });
    for (const name of ["location", "localStorage", "matchMedia", "document"]) watch(name);
    try {
      vi.resetModules();
      await import("../src/appearance/store.ts");
      await import("../src/appearance/AppearanceSection.tsx");
    } finally {
      for (const name of ["location", "localStorage", "matchMedia", "document"])
        delete (globalThis as Record<string, unknown>)[name];
    }
    expect(touched).toEqual([]);
  });
});

const SIX = {
  background: "#0e1a26",
  sidebar: "#0a131c",
  accent: "#e0b040",
  messages: "#e0b040",
  text: "#f2f2f0",
  secondary: "#4080c0",
};
const LIGHT_SIX = { ...SIX, background: "#f7f4ec", sidebar: "#efe9dc", text: "#1a1a1a" };
const DRAFT = { name: "Harbour", light: LIGHT_SIX, dark: SIX };
const PLAIN = /^(?:#[0-9a-f]{6}(?:[0-9a-f]{2})?|transparent)$/;

describe("F-774: themes made on this device", () => {
  it("keeps a theme across a restart, and uses it", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    const kept = store.keepDraft(DRAFT);
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.theme).toMatchObject({ name: "Harbour", saved: true });
    expect(kept.theme.id).toMatch(/^custom-[0-9a-f]{16}$/);
    expect(store.get()).toMatchObject({ light: kept.theme.id, dark: kept.theme.id });

    const again = here.host();
    const restarted = createAppearanceStore(again.host);
    restarted.start();
    expect(restarted.get().saved).toEqual([kept.theme]);
    expect(again.dataset.palette).toBe(kept.theme.id);
    // What is kept is only colours this code wrote.
    const record = JSON.parse(here.storage.get("saved-themes")!);
    for (const side of ["light", "dark"])
      for (const value of Object.values(record[0][side])) expect(value).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("checks a draft's colours itself, whoever made it", () => {
    const store = createAppearanceStore(device().host().host);
    for (const bad of ["url(https://example.com/x)", "var(--bg)", "red", "#123456;x", 7])
      expect(store.keepDraft({ ...DRAFT, dark: { ...SIX, accent: bad as string } })).toEqual({
        ok: false,
        line: "accent isn't a color.",
      });
    expect(store.keepDraft({ ...DRAFT, name: "\u0000 " })).toEqual({
      ok: false,
      line: "Name your theme using 1–48 characters.",
    });
    expect(store.previewDraft({ ...DRAFT, light: { ...LIGHT_SIX, text: "url(x)" } })).toEqual({
      ok: false,
      line: "text isn't a color.",
    });
    expect(store.get().saved).toEqual([]);
  });

  it("previews a draft over the theme in use, keeps nothing, and puts it back", () => {
    const here = device();
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    expect(store.previewDraft(DRAFT, "light")).toEqual({ ok: true });
    expect(page.dataset).toMatchObject({ palette: "preview", theme: "light" });
    expect(page.style.get("--bg")).toMatch(/^#/);
    expect(here.storage.size).toBe(0);
    store.previewDraft(null);
    expect(page.dataset).toMatchObject({ palette: "clawtrate", theme: "dark" });
    expect(page.style.size).toBe(0);
  });

  it("Undo after keeping takes the theme away and puts back what was in use", () => {
    const store = createAppearanceStore(device().host().host);
    store.chooseTheme("ember");
    store.chooseMode("light");
    const kept = store.keepDraft(DRAFT, "dark");
    if (!kept.ok) throw new Error(kept.line);
    expect(store.get()).toMatchObject({ mode: "dark", dark: kept.theme.id });
    store.undoKeep(kept.undo);
    expect(store.get()).toMatchObject({ mode: "light", light: "ember", dark: "ember", saved: [] });
  });

  it("deletes a theme with nothing asked, back to Clawtrate where it was used, and Undo brings both back", () => {
    const store = createAppearanceStore(device().host().host);
    const first = store.keepDraft({ ...DRAFT, name: "First" });
    const second = store.keepDraft({ ...DRAFT, name: "Second" });
    if (!first.ok || !second.ok) throw new Error("not kept");
    store.chooseTheme(first.theme.id, "dark");
    store.chooseTheme("iris", "light");
    const undo = store.deleteTheme(first.theme.id)!;
    expect(store.get()).toMatchObject({ dark: "clawtrate", light: "iris" });
    expect(store.get().saved.map((theme) => theme.name)).toEqual(["Second"]);
    store.restoreTheme(undo);
    expect(store.get().saved.map((theme) => theme.name)).toEqual(["Second", "First"]);
    expect(store.get()).toMatchObject({ dark: first.theme.id, light: "iris" });
  });

  it("names a copy and a taken name with a number", () => {
    const store = createAppearanceStore(device().host().host);
    expect(store.duplicateTheme("ocean")).toMatchObject({ name: "Ocean copy" });
    expect(store.duplicateTheme("ocean")).toMatchObject({ name: "Ocean copy 2" });
    const kept = store.keepDraft({ ...DRAFT, name: "ocean" });
    expect(kept.ok && kept.theme.name).toBe("ocean 2");
    const long = store.keepDraft({ ...DRAFT, name: "x".repeat(48) });
    const again = store.keepDraft({ ...DRAFT, name: "x".repeat(48) });
    expect(long.ok && long.theme.name).toBe("x".repeat(48));
    expect(again.ok && again.theme.name).toBe(`${"x".repeat(46)} 2`);
  });

  it("edits a saved theme in place", () => {
    const store = createAppearanceStore(device().host().host);
    const kept = store.keepDraft(DRAFT);
    if (!kept.ok) throw new Error(kept.line);
    const edited = store.saveTheme({ ...kept.theme, name: "Harbour night" });
    expect(edited).toMatchObject({ theme: { id: kept.theme.id } });
    expect(store.get().saved.map((theme) => theme.name)).toEqual(["Harbour night"]);
  });

  it("#3438: Delete and Undo retain unreadable overrides on the device but leave them out of exports", () => {
    const id = "custom-abc123456789abcd";
    const base = savedRecord({ ...THEMES.find((item) => item.id === "iris")!, id });
    const record = {
      ...base,
      dark: { ...base.dark, tokens: { "--future": "#abcdef", "--border": "#123456" } },
      light: { ...base.light, tokens: { "--text": "damaged" } },
    };
    const here = device({
      "saved-themes": JSON.stringify([record]),
      themes: JSON.stringify({ dark: id, light: id }),
    });
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    const undo = store.deleteTheme(id)!;
    expect(here.storage.has("saved-themes")).toBe(false);
    expect(store.restoreTheme(undo)).toBe(true);
    // The built-in Iris still owns its name. Undo keeps every override under the new name.
    expect
      .soft(JSON.parse(here.storage.get("saved-themes")!))
      .toEqual([{ ...record, name: "Iris 2" }]);
    expect(page.style.has("--future")).toBe(false);
    const exported = JSON.parse(themeFileText(store.shownTheme(), "dark"));
    expect(exported.colors.tokens).toEqual({ "--border": "#123456" });
    expect(exported.variants.light.tokens).toBeUndefined();
  });

  for (const [problem, field] of [
    ["unknown key", { "--future": "#abc123" }],
    ["damaged value", { "--text": "damaged" }],
  ] as const) {
    it(`#3438: a stored ${problem} survives a preference, rename and another save without being painted or exported`, () => {
      // Without Iris's own stars: a picture never keeps a gallery theme's light or weather.
      const { alive: _alive, ...iris } = THEMES.find((t) => t.id === "iris")!;
      const theme = {
        ...iris,
        name: "Harbour",
        id: "custom-abc123456789abcd",
        wallpaper: "a".repeat(64),
        wallpaperMotion: "b".repeat(64),
      };
      const tokens = { "--border": "#11223344", ...field };
      const record = savedRecord(theme);
      const bad = { ...record, dark: { ...record.dark, tokens } };
      const here = device({
        "saved-themes": JSON.stringify([bad]),
        themes: JSON.stringify({ dark: theme.id, light: theme.id }),
      });
      const page = here.host();
      const store = createAppearanceStore(page.host);
      store.start();
      const loaded = store.shownTheme();
      expect(loaded).toMatchObject(theme);
      expect(store.get().saved).toEqual([loaded]);
      expect(store.get()).toMatchObject({ light: theme.id, dark: theme.id });
      expect(page.style.get("--border")).toBe("#11223344");
      expect(page.style.has("--future")).toBe(false);
      expect(page.style.get("--text")).toMatch(/^#[0-9a-f]{6}$/);
      expect(JSON.parse(themeFileText(loaded, "dark")).colors.tokens).toEqual({
        "--border": "#11223344",
      });
      const raw = () =>
        JSON.parse(here.storage.get("saved-themes") ?? "[]").find(
          (item: { id: string }) => item.id === theme.id,
        );
      store.chooseBubbles("neutral");
      expect(raw()).toEqual(bad);
      store.saveTheme({ ...loaded, name: "Harbour night" });
      const renamed = { ...bad, name: "Harbour night" };
      expect(raw()).toEqual(renamed);
      store.saveTheme({ ...theme, id: "", name: "Day" });
      expect(raw()).toEqual(renamed);
      const previous = here.storage.get("saved-themes");
      expect(
        store.importTheme(JSON.stringify({ version: 1, appearance: "dark", colors: bad.dark })),
      ).toMatchObject({ ok: false });
      expect(here.storage.get("saved-themes")).toEqual(previous);
    });
  }

  it("#3438 #3447: edited and imported themes keep disabled labels readable without changing untouched built-in themes", () => {
    const page = device().host();
    const store = createAppearanceStore(page.host);
    store.start();
    const key = "--button-disabled-label";
    for (const theme of THEMES) {
      store.chooseTheme(theme.id, "dark");
      expect(page.style.has(key), theme.id).toBe(false);
    }
    const clawtrate = THEMES.find((theme) => theme.id === "clawtrate")!;
    for (const token of ["--border", "--button-line", "--bg-raised"] as const) {
      store.previewTheme(
        {
          id: "",
          name: "Clawtrate 2",
          light: clawtrate.light,
          dark: { ...clawtrate.dark, tokens: { [token]: "#12345678" } },
        },
        "dark",
      );
      expect(page.style.has(key), `unrelated pick ${token}`).toBe(false);
    }
    store.previewTheme(null);
    for (const token of ["--bg-bubble", "--bg", "--bg-rail", "--text", "--text-muted", undefined]) {
      const colors = {
        background: "#101112",
        accent: "#00cd99",
        ...(token && { tokens: { [token]: "#ffffff" } }),
      };
      const file = JSON.stringify({ version: 1, name: "Harbour", appearance: "dark", colors });
      expect(store.importTheme(file)).toMatchObject({ ok: true });
      const label = page.style.get(key) ?? page.style.get("--text-muted")!;
      const fill = mix(page.style.get("--bg-bubble")!, page.style.get("--text")!, 0.1);
      expect(contrastOf(label, fill), token).toBeGreaterThanOrEqual(4.5);
      // Muted text #ffffff already clears 4.5:1, so it needs no separate disabled label.
      expect(page.style.has(key), token).toBe(token !== "--text-muted");
    }
  });

  it("imports a file as a new theme every time, and refuses one that isn't", () => {
    const store = createAppearanceStore(device().host().host);
    const kept = store.keepDraft(DRAFT);
    if (!kept.ok) throw new Error(kept.line);
    const text = JSON.stringify({
      version: 1,
      name: "Harbour",
      appearance: "dark",
      colors: { background: "#0e1a26", accent: "#e0b040" },
      css: "body{}",
    });
    const done = store.importTheme(text);
    expect(done).toMatchObject({ ok: true, line: "Imported Harbour 2, using its colors only." });
    expect(store.get().saved).toHaveLength(2);
    expect(store.importTheme("{nope")).toEqual({
      ok: false,
      line: "That isn't a Clawtrate theme file.",
    });
    expect(store.get().saved).toHaveLength(2);
  });

  it("paints and keeps for the first frame only plain colours", () => {
    const here = device();
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    store.keepDraft(DRAFT);
    for (const [name, value] of page.style)
      if (!name.startsWith("--shadow")) expect(`${name}: ${value}`).toMatch(/: #|: transparent$/);
    const paint = JSON.parse(here.storage.get("paint")!);
    for (const side of ["light", "dark"])
      for (const value of Object.values(paint[side])) expect(value).toMatch(PLAIN);
  });

  it("ignores saved records it can't read, and never paints them", () => {
    const here = device({
      "saved-themes": JSON.stringify([
        { id: "custom-0123456789abcdef", name: "Bad", light: { background: "url(x)" }, dark: {} },
      ]),
      themes: JSON.stringify({ light: "custom-0123456789abcdef", dark: "custom-0123456789abcdef" }),
    });
    const page = here.host();
    const store = createAppearanceStore(page.host);
    store.start();
    expect(store.get()).toMatchObject({ saved: [], light: "clawtrate", dark: "clawtrate" });
    expect(page.style.size).toBe(0);
  });
});

describe("F-775: Undo for a pick", () => {
  it("steps back through themes picked and modes chosen, one write each, newest first", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    expect(store.picks()).toEqual([]);
    store.chooseTheme("ember");
    store.chooseMode("light");
    store.chooseTheme("ocean", "dark");
    expect(store.picks().map((each) => each.kind)).toEqual(["theme", "mode", "theme"]);
    const writes: string[] = [];
    const listen = store.subscribe(() => writes.push(JSON.stringify(store.get())));
    store.undoPick();
    expect(store.get()).toMatchObject({ mode: "light", light: "ember", dark: "ember" });
    expect(writes).toHaveLength(1);
    store.undoPick();
    expect(store.get()).toMatchObject({ mode: "dark", light: "ember", dark: "ember" });
    store.undoPick();
    expect(store.get()).toMatchObject({ mode: "dark", light: "clawtrate", dark: "clawtrate" });
    expect(store.picks()).toEqual([]);
    listen();
    expect(here.storage.get("theme")).toBe("dark");
  });

  it("is cleared by a theme kept, edited, imported or removed, whose own Undo it then is", () => {
    const store = createAppearanceStore(device().host().host);
    store.chooseTheme("ember");
    const kept = store.keepDraft(DRAFT);
    if (!kept.ok) throw new Error(kept.line);
    expect(store.picks()).toEqual([]);
    // Your messages' fill isn't a pick, and leaves the picks as they are.
    store.chooseTheme("ocean");
    store.chooseBubbles("neutral");
    expect(store.picks()).toHaveLength(1);
  });

  it("keeps whether the theme designer made a theme, across a restart", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    const made = store.keepDraft(DRAFT, undefined, { designed: true });
    const plain = store.keepDraft({ ...DRAFT, name: "Plain" });
    if (!made.ok || !plain.ok) throw new Error("not kept");
    // Edited by hand, it is still the designer's.
    const { designed: _made, ...edited } = made.theme;
    store.saveTheme({ ...edited, name: "Harbour edited" });
    const restarted = createAppearanceStore(here.host().host);
    const saved = restarted.get().saved;
    expect(saved.find((theme) => theme.id === made.theme.id)).toMatchObject({
      name: "Harbour edited",
      designed: true,
    });
    expect(saved.find((theme) => theme.id === plain.theme.id)?.designed).toBeUndefined();
  });
});

describe("keeping a theme from outside the dialog", () => {
  it("refuses a palette colour that isn't one, and keeps nothing", () => {
    const store = createAppearanceStore(device().host().host);
    const ocean = store.catalog().find((theme) => theme.id === "ocean")!;
    expect(() =>
      store.saveTheme({
        ...ocean,
        id: "",
        name: "Bad",
        dark: { ...ocean.dark, canvas: "url(https://example.com/x)" },
      }),
    ).toThrow("canvas isn't a color.");
    expect(store.get().saved).toEqual([]);
  });
});

describe("#3218: keeping a theme's settings", () => {
  const theme = {
    ...THEMES[0]!,
    id: "custom-0123456789abcdef",
    name: "Sky",
    scene: "aurora",
  } as const;

  it("keeps an imported scene through colour edits, refinement, Undo, duplication and restart", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    expect(
      store.importTheme(
        JSON.stringify({ version: 1, name: "Sky", colors: { accent: "#abc" }, scene: "aurora" }),
      ),
    ).toMatchObject({
      ok: true,
      line: "Imported Sky.",
      theme: { scene: "aurora" },
    });
    const { id, light, dark } = store.shownTheme();
    store.saveTheme({ id, light, dark, name: "Sky blue" });
    const change = storeHost(store).refine(DRAFT);
    if ("refused" in change) throw new Error(change.refused);
    expect(store.shownTheme()).toMatchObject({ id, scene: "aurora" });
    change.undo();
    expect(store.duplicateTheme(id)).toMatchObject({ scene: "aurora" });
    const again = createAppearanceStore(here.host().host);
    expect(again.get().saved.map((each) => each.scene)).toEqual(["aurora", "aurora"]);
    expect(JSON.parse(themeFileText(again.shownTheme(), "dark")).scene).toBe("aurora");
  });

  it("refuses an invalid choice before it can change storage or the theme in use", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    expect(() =>
      store.saveTheme({ ...theme, scene: "other" } as unknown as typeof theme),
    ).toThrow();
    expect(store.get().saved).toEqual([]);
    expect(here.storage.size).toBe(0);
  });

  it("recovers settings by id after a colour-only build rewrites the saved list", () => {
    const here = device();
    const store = createAppearanceStore(here.host().host);
    const result = store.saveTheme(theme);
    if ("refused" in result) throw new Error(result.refused);
    const saved = result.theme;
    const plain = store.keepDraft(DRAFT);
    if (!plain.ok) throw new Error(plain.line);
    const records = JSON.parse(here.storage.get("saved-themes")!);
    expect(records[1].scene).toBe("aurora");
    delete records[1].scene;
    records[1].name = "Renamed";
    here.storage.set("saved-themes", JSON.stringify(records.reverse()));
    const again = createAppearanceStore(here.host().host);
    expect(again.get().saved[0]).toMatchObject({ id: saved.id, name: "Renamed", scene: "aurora" });
    expect(again.get().saved[1]).not.toHaveProperty("scene");
    again.deleteTheme(saved.id);
    expect([...here.storage.values()].join(" ")).not.toContain("aurora");
  });

  it("leaves newer local choices on disk without using or sharing them", () => {
    const newer = { scene: "future", additional: { setting: 42 } };
    const here = device({ "saved-themes": JSON.stringify([{ ...savedRecord(theme), ...newer }]) });
    const store = createAppearanceStore(here.host().host);
    const [loaded] = store.get().saved;
    expect(loaded).not.toHaveProperty("scene");
    expect(loaded).not.toHaveProperty("additional");
    store.saveTheme({ ...loaded!, name: "Renamed" });
    expect(JSON.parse(here.storage.get("saved-themes")!)[0]).toMatchObject({
      ...newer,
      name: "Renamed",
    });
    expect(themeFileText(store.shownTheme(), "light")).not.toMatch(/future|additional/);
  });
});

describe("checking wallpaper before a change", () => {
  for (const side of ["light", "dark"] as const) {
    it(`keeps both appearances and Undo when the ${side} scene fails in New, Refine or the switch`, () => {
      const here = device();
      const { host } = here.host();
      const line = `The ${side} theme still has unreadable text after contrast adjustment. Your theme is unchanged.`;
      const check = vi.fn((_: unknown, mode: string) => (mode === side ? line : undefined));
      host.checkScene = check;
      const store = createAppearanceStore(host);
      const studio = storeHost(store);
      store.chooseTheme("ocean");
      const before = store.get();
      const draft = { ...studio.current(), name: "Sky" };
      expect(studio.keep(draft)).toEqual({ refused: line });
      expect(studio.refine(draft)).toEqual({ refused: line });
      expect(store.get()).toBe(before);
      expect(store.undoes()).toBe("theme switch");
      studio.chooseExtended?.(false);
      check.mockClear();
      expect(studio.keep(draft)).toMatchObject({ name: "Sky" });
      expect(check).not.toHaveBeenCalled();
      const saved = store.get();
      expect(studio.chooseExtended?.(true)).toEqual({ line });
      expect(store.get()).toBe(saved);
      check.mockClear();
      host.checkScene = () => undefined;
      studio.chooseExtended?.(true);
      host.checkScene = check;
      expect(studio.refine(draft)).toEqual({ refused: line });
      expect(store.get().saved).toBe(saved.saved);
    });
  }
});

it("keeps Colors only and the Undo step when a wallpaper cannot be brought back", () => {
  const { host } = device({ extended: "on" }).host();
  const store = createAppearanceStore(host);
  const studio = storeHost(store);
  studio.chooseExtended?.(false);
  const line =
    "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.";
  host.checkScene = () => line;
  expect(studio.undoPick?.()).toEqual({ line });
  expect(store.get().extended).toBe(false);
  expect(studio.undoes?.()).toBe("colors only");
  host.checkScene = () => undefined;
  expect(studio.undoPick?.()).toBeUndefined();
  expect(store.get().extended).toBe(true);
  expect(studio.picks?.()).toEqual([]);
});
