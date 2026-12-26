// A bot's change to what the page keeps on its device (#3873): the page makes the write its own
// control makes and says what it was and is. Against the page's own stores over a made-up storage.
import type { AppSettingAsk, ClawtrateBridge, PageSetting } from "@clawtrate/core";
import { PAGE_SETTINGS } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = {} as ClawtrateBridge;
const storage = new Map<string, string>();
let full = false;

/** The page as it opens, over what the device kept. */
async function page() {
  vi.resetModules();
  const { answerAppSetting } = await import("../src/app-settings.ts");
  const { appearanceStore } = await import("../src/appearance/store.ts");
  const { useShowCommands } = await import("../src/preferences.ts");
  const { themePanel } = await import("../src/appearance/theme-panel.ts");
  const ask = (given: AppSettingAsk<PageSetting>) => answerAppSetting(bridge, given);
  const set = (setting: PageSetting, value: string) => ask({ do: "set", setting, value });
  return { ask, set, store: appearanceStore(), useShowCommands, themePanel };
}
beforeEach(() => {
  storage.clear();
  full = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem(key: string, value: string) {
      if (full) throw new Error("The quota has been exceeded.");
      storage.set(key, value);
    },
    removeItem(key: string) {
      if (full) throw new Error("The quota has been exceeded.");
      storage.delete(key);
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("#3873: a bot's change to what the page keeps", () => {
  it("#3873: each setting is set, says what it was and is, is kept on the device, and is put back", async () => {
    const values: [PageSetting, string, string][] = [
      ["appearance", "light", "Light"],
      ["your_messages", "neutral", "Neutral"],
      ["sidebar_pictures", "large", "Large"],
      ["show_commands", "on", "On"],
      ["show_thinking", "on", "On"],
    ];
    const first = await page();
    for (const [setting, value, name] of values) {
      const was = await first.set(setting, value);
      expect(was, setting).toMatchObject({ set: { to: { value, name } } });
      const { from, to } = (was as { set: { from: { value: string }; to: { value: string } } }).set;
      expect(from.value, setting).not.toBe(value);
      // Another window reads what this one kept.
      expect(await (await page()).set(setting, value), setting).toMatchObject({
        set: { from: { value }, to: { value } },
      });
      const back = { do: "put-back", setting, value: from.value, was: to.value } as const;
      expect(await first.ask(back), setting).toMatchObject({ set: { to: from } });
      // Pressed again after its answer was lost, it ends the same.
      expect(await first.ask(back), setting).toMatchObject({ set: { from, to: from } });
    }
  });

  it("#3873: a theme is picked by its name for light and dark, and Undo brings each back", async () => {
    const { set, ask, store } = await page();
    const [one, other] = store.catalog().filter(({ id }) => id !== store.get().light);
    store.chooseTheme(one!.id, "dark");
    const before = store.get();
    expect(before.light).not.toBe(before.dark);
    const done = await set("theme", other!.name.toUpperCase());
    expect(done).toMatchObject({ set: { to: { name: other!.name } } });
    expect(store.get()).toMatchObject({ light: other!.id, dark: other!.id });
    const { from, to } = (done as { set: { from: { value: string }; to: { value: string } } }).set;
    await ask({ do: "put-back", setting: "theme", value: from.value, was: to.value });
    expect(store.get()).toMatchObject({ light: before.light, dark: before.dark });
  });

  it("#3873: a theme there isn't says the ones there are, and a kept value that stands for nothing is not found", async () => {
    const { set, ask, store } = await page();
    const before = store.get();
    expect(await set("theme", "Nowhere")).toEqual({
      ...{ refused: "not-found", choices: store.catalog().map(({ name }) => name) },
    });
    const { light, dark } = before;
    const was = JSON.stringify([light, dark]);
    for (const value of ["", "{", "null", '["gone","gone"]', `["${light}"]`])
      expect(await ask({ do: "put-back", setting: "theme", value, was }), value).toMatchObject({
        refused: "not-found",
      });
    expect(
      await ask({ do: "put-back", setting: "appearance", value: "blue", was: before.mode }),
    ).toEqual({ refused: "not-found" });
    expect(store.get()).toEqual(before);
  });

  it("#3873: what the person changed since is left as it is", async () => {
    const { set, ask, store } = await page();
    await set("appearance", "light");
    store.chooseMode("system");
    expect(
      await ask({ do: "put-back", setting: "appearance", value: "dark", was: "light" }),
    ).toEqual({ refused: "changed" });
    expect(store.get().mode).toBe("system");
  });

  it("#3873: what the device doesn't keep isn't changed, and the answer says so", async () => {
    const { set, store, useShowCommands } = await page();
    const before = store.get();
    full = true;
    expect(await set("appearance", "light")).toEqual({ refused: "not-saved" });
    expect(await set("show_commands", "on")).toEqual({ refused: "not-saved" });
    expect(store.get().mode).toBe(before.mode);
    expect(useShowCommands.get()).toBe(false);
  });

  it("#3873: a theme isn't changed under one the person is editing", async () => {
    const { set, store, themePanel } = await page();
    vi.spyOn(themePanel, "changedEdit").mockReturnValue({ name: "Mine", serial: 1 });
    const before = store.get();
    const other = store.catalog().find(({ id }) => id !== before.light)!;
    expect(await set("theme", other.name)).toEqual({ refused: "busy" });
    expect(store.get()).toEqual(before);
    // The rest of the settings don't touch the edit.
    expect(await set("your_messages", "neutral")).toMatchObject({ set: {} });
  });

  it("#3873: a read gives every setting's name, and the themes there are", async () => {
    const { ask, store } = await page();
    const read = (await ask({ do: "read" })) as {
      settings: { setting: string; name: string; choices?: string[] }[];
    };
    expect(read.settings.map(({ setting }) => setting)).toEqual([...PAGE_SETTINGS]);
    expect(read.settings.find(({ setting }) => setting === "theme")!.choices).toEqual(
      store.catalog().map(({ name }) => name),
    );
    expect(read.settings.filter(({ choices }) => choices !== undefined)).toHaveLength(1);
  });
});
