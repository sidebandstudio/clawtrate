// Settings › Appearance's store: a choice repaints the page and is kept on this device, "system"
// follows the computer, an unknown saved theme falls back to the default, and importing the module
// touches nothing.
import { describe, expect, it, vi } from "vitest";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";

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
      bubbles: "accent",
    });
    expect(page.dataset).toMatchObject({ theme: "dark", palette: "clawtrate" });
    expect(page.style.size).toBe(0);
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
