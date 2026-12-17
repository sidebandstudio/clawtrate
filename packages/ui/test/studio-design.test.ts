import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import { fullDesign, interfaceDesign } from "./studio-design.ts";
import { THEME_SCHEMA, extendedThemeSchema } from "../src/appearance/designer/answer.ts";
import { createDesignerSession } from "../src/appearance/designer/session.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import { createAppearanceStore } from "../src/appearance/store.ts";
import { readThemeFile, themeFileText } from "../src/appearance/theme-file.ts";
import { DRAW_FAILURE } from "../src/appearance/scene.ts";
import { DEFAULT_LOOK } from "../src/appearance/theme-settings.ts";
import * as wallpaper from "../src/appearance/wallpaper.ts";

const palette = {
  name: "Inlet",
  dark: {
    background: "#101828",
    sidebar: "#0b1220",
    accent: "#d4a84b",
    messages: "#26334d",
    text: "#f2ede1",
    secondary: "#7d93c7",
  },
  light: {
    background: "#f7f3ea",
    sidebar: "#ece4d3",
    accent: "#9a6b12",
    messages: "#e8dcc0",
    text: "#1d2433",
    secondary: "#53689c",
  },
};
const design = { ...palette, ...fullDesign };
const redrawn = {
  ...design,
  name: "Unexpected",
  change: "art",
  scene: "desert",
  art: { ...design.art, layers: ["leaves #d99a38 90 120 20 100 80 20", ...design.art.layers] },
  dark: { ...palette.dark, background: "#111111" },
  style: { ...design.style, font: "mono", shape: "angular" },
  layout: { ...design.layout, shot: "wide" },
};
const { art: _drawing, ...ui } = { ...redrawn, change: "ui" };

function device() {
  const values = new Map([["extended", "on"]]);
  const checkScene = vi.fn((_theme: unknown, _mode: string): string | undefined => undefined);
  const open = () =>
    createAppearanceStore({
      read: (key) => values.get(key) ?? null,
      write(key, value) {
        if (value === null) values.delete(key);
        else values.set(key, value);
      },
      search: () => "",
      root: () => null,
      systemLight: () => false,
      onSystemChange: () => () => {},
      checkScene,
    });
  const store = open();
  const host = storeHost(store);
  const sent: Extract<BridgeCommand, { type: "askAgent" }>[] = [];
  let reply: unknown;
  const invoke = async (command: BridgeCommand) => {
    if (command.type !== "askAgent") throw Error("Unexpected command");
    sent.push(command);
    return { answer: reply };
  };
  const session = createDesignerSession({ invoke: invoke as ClawtrateBridge["invoke"] });
  const ask = (words: string, answer: unknown) => {
    reply = answer;
    if (session.get().question !== words) session.type(words);
    return session.ask(host, { subscription: "script", model: "test" });
  };
  return { values, open, checkScene, store, host, sent, session, ask };
}

it("asks for a complete new design and checks the actual drawing on both sides before saving", async () => {
  const { ask, sent, open, store, checkScene, values } = device();
  checkScene.mockImplementationOnce(() => {
    expect(values.has("saved-themes")).toBe(false);
    return undefined;
  });
  await expect(ask("an inlet at dusk", design)).resolves.toHaveProperty("kept");
  expect(sent[0]).toMatchObject({
    prompt: "an inlet at dusk",
    schema: extendedThemeSchema("both"),
  });
  const saved = store.shownTheme();
  expect(saved).toMatchObject({
    art: design.art,
    layout: design.layout,
    look: design.style,
    scene: "harbor",
  });
  expect(checkScene.mock.calls).toEqual(
    expect.arrayContaining([
      [saved, "dark"],
      [saved, "light"],
    ]),
  );
  expect(open().shownTheme()).toEqual(saved);
  expect(readThemeFile(themeFileText(saved, "light"))).toMatchObject({
    art: design.art,
    layout: saved.layout,
    look: saved.look,
  });
  const record = JSON.parse(values.get("saved-themes")!);
  delete record[0].art;
  values.set("saved-themes", JSON.stringify(record));
  expect(open().shownTheme().art).toEqual(design.art);
});

it("sends the default interface style when refining Ocean and only the palettes in Colors only", async () => {
  const { store, host, session, sent, ask } = device();
  store.chooseTheme("ocean");
  session.refine(host);
  await ask("make the accent warmer", ui);
  expect(JSON.parse(sent[0]!.prompt.split("\n").at(-1)!).style).toEqual(DEFAULT_LOOK);
  store.chooseExtended(false);
  await ask("make the sidebar cooler", palette);
  expect(JSON.parse(sent[1]!.prompt.split("\n").at(-1)!)).not.toHaveProperty("style");
});

for (const saved of [true, false]) {
  for (const split of [true, false]) {
    it(`a drawing edit on a ${saved ? "saved" : "built-in"} theme updates ${split ? "only the side in use" : "both matching sides"}`, async () => {
      const { store, open, session, host, ask } = device();
      if (saved) await ask("an inlet", design);
      else store.chooseTheme("grove");
      if (split) store.chooseTheme("ocean", "light");
      store.chooseMode("dark");
      session.refine(host);
      const before = store.get();
      await expect(ask("edit the drawing only", redrawn)).resolves.toHaveProperty("kept");
      const reopened = open();
      const current = reopened.shownTheme();
      expect(current.art?.layers).toEqual(redrawn.art.layers);
      expect(current.saved).toBe(true);
      expect(reopened.get()).toMatchObject({
        mode: "dark",
        dark: current.id,
        light: split ? "ocean" : current.id,
      });
      session.undo();
      expect(open().get()).toEqual(before);
    });
  }
}

for (const [extended, flip] of [
  [false, false],
  [false, true],
  [true, true],
] as const) {
  it(`checks and saves the same wallpaper palettes across a late selection (Extended ${extended}, switch changed ${flip})`, async ({
    onTestFinished,
  }) => {
    const { store, open, session, host, ask } = device();
    if (!extended) store.chooseExtended(false);
    const base = store.shownTheme();
    const custom = { warning: "#997700", raised: "#242536" };
    store.saveTheme({
      ...base,
      id: "",
      name: "Inlet photo",
      dark: { ...base.dark, ...custom },
      wallpaper: "b".repeat(64),
      wallpaperContrast: "original",
    });
    session.refine(host);
    const checking = Promise.withResolvers<Awaited<ReturnType<typeof wallpaper.loadWallpaper>>>();
    const load = vi.spyOn(wallpaper, "loadWallpaper").mockReturnValue(checking.promise);
    onTestFinished(() => {
      load.mockRestore();
    });
    const pending = ask(
      "change only the accent color",
      extended ? { ...palette, ...interfaceDesign } : palette,
    );
    if (flip) store.chooseExtended(!extended);
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    const checked = load.mock.calls[0]![1];
    store.chooseTheme("ocean");
    checking.resolve({ url: "", wallpaperContrast: "quiet" });
    await expect(pending).resolves.toMatchObject({ saved: palette.name });
    const reopened = open();
    expect(reopened.shownTheme().id).toBe("ocean");
    const saved = reopened.get().saved[0]!;
    expect(saved).toMatchObject({
      light: checked.light,
      dark: checked.dark,
      wallpaperContrast: "quiet",
    });
    if (extended) expect(saved.dark).toMatchObject(custom);
    else expect(saved.dark.warning).not.toBe(custom.warning);
  });
}

it("an interrupted Undo cannot recover the drawing it removed from the settings backup", async () => {
  const { ask, host, session, open, values } = device();
  host.keep(palette);
  const original = open().shownTheme();
  session.refine(host);
  await ask("a golden inlet", design);
  expect(open().shownTheme().art).toEqual(design.art);
  const before = new Map(values);
  const writes = vi.spyOn(values, "set");
  session.undo();
  const first = writes.mock.calls.find(([key]) => key === "saved-themes")!;
  writes.mockRestore();
  expect(open().shownTheme()).toEqual(original);
  // Replay just the first list write, with the old backup still in place.
  values.set("saved-themes", first[1]);
  values.set("theme-settings", before.get("theme-settings")!);
  expect(open().shownTheme()).toEqual(original);
});

it("an art critique keeps both palettes, layout, name and every unchanged brush and grain through reload and Undo", async () => {
  const { ask, sent, open, store, session } = device();
  await ask("an inlet", design);
  const before = store.shownTheme();
  await expect(ask("add leaves to the drawing", redrawn)).resolves.toHaveProperty("kept");
  const after = open().shownTheme();
  expect(sent[1]?.schema).toEqual(extendedThemeSchema("art"));
  expect(JSON.parse(sent[1]!.prompt.split("\n").at(-1)!)).toMatchObject({
    art: design.art,
    style: design.style,
    layout: design.layout,
  });
  expect(after).toEqual({ ...before, art: { ...redrawn.art, scatter: expect.any(Array) } });
  expect(after.art!.scatter).toHaveLength(redrawn.art.layers.length + 1);
  const fewer = { ...redrawn, art: design.art };
  await ask("redraw the trees", fewer);
  expect(sent[2]!.prompt).not.toContain("scatter");
  expect(open().shownTheme().art?.scatter).toEqual(after.art!.scatter!.slice(1));
  session.undo();
  expect(open().shownTheme()).toEqual(after);
  session.undo();
  expect(open().shownTheme()).toEqual(before);
});

it("a specific interface edit keeps the drawing, unrequested control values and untouched colours", async () => {
  const { ask, sent, open, store } = device();
  await ask("an inlet", design);
  const before = store.shownTheme();
  const mono = { ...palette, ...interfaceDesign, style: { ...design.style, font: "mono" } };
  await ask("change only the font", mono);
  expect(sent[1]?.schema).toEqual(extendedThemeSchema("ui"));
  expect(open().shownTheme()).toEqual({ ...before, look: { ...before.look, font: "mono" } });
  await ask("a darker sidebar in dark mode only", {
    ...mono,
    dark: { ...mono.dark, sidebar: "#030405" },
  });
  expect(open().shownTheme()).toEqual({
    ...before,
    look: { ...before.look, font: "mono" },
    dark: { ...before.dark, sidebar: "#030405" },
  });
  await ask("make it more serene", ui);
  expect(sent[3]?.schema).toEqual(extendedThemeSchema("refine"));
  expect(open().shownTheme()).toMatchObject({ art: before.art, look: ui.style, layout: ui.layout });
});

it("refuses a mismatched change, a malformed drawing and an unchanged art answer without replacing the draft", async () => {
  const { ask, values, session } = device();
  await ask("an inlet", design);
  const before = new Map(values);
  for (const [words, bad, line] of [
    [
      "change only the drawing",
      ui,
      "The model returned an invalid edit. Your design is unchanged. Try one change at a time.",
    ],
    [
      "make the sidebar darker",
      design,
      "The model returned an invalid edit. Your design is unchanged. Try one change at a time.",
    ],
    [
      "add a moon",
      { ...redrawn, art: { ...design.art, layers: [...design.art.layers, "<path/>"] } },
      "The model couldn’t finish the wallpaper. Your current theme is unchanged. Try a simpler scene.",
    ],
    [
      "redraw the moon",
      { ...design, change: "art" },
      "The drawing didn’t change. Try asking for a specific improvement.",
    ],
  ] as const) {
    await expect(ask(words, bad)).resolves.toEqual({ failure: line });
    expect(values).toEqual(before);
    expect(session.get()).toMatchObject({ question: words, failure: line });
    expect(session.get().turns).toHaveLength(1);
  }
});

it.each([
  [{ scene: "unlisted" }, "The model returned an unsupported scene. Your theme is unchanged."],
  [
    { name: "" },
    "The model returned an invalid theme name or description. Your theme is unchanged.",
  ],
  [{ dark: {} }, "The dark palette has a missing or invalid color. Your theme is unchanged."],
  [{ light: {} }, "The light palette has a missing or invalid color. Your theme is unchanged."],
  [{ layout: {} }, "The layout didn’t pass validation. Your current theme is unchanged."],
  [
    { style: {} },
    "The model couldn’t finish the wallpaper. Your current theme is unchanged. Try a simpler scene.",
  ],
  [
    { extra: "é".repeat(13000) },
    "The reply was too large to open. Your theme is unchanged. Try a simpler scene.",
  ],
] as const)(
  "keeps the prompt and reports why an Extended design failed · %#",
  async (fields, failure) => {
    const { ask, session, values } = device();
    await expect(ask("an inlet", { ...design, ...fields })).resolves.toEqual({ failure });
    expect(values.has("saved-themes")).toBe(false);
    expect(session.get()).toMatchObject({ question: "an inlet", failure, turns: [] });
  },
);

it("Undo removes the first drawing, scene, style and layout from both stores", async () => {
  const { ask, session, host, store, open, values } = device();
  host.keep(palette);
  const before = store.shownTheme();
  session.refine(host);
  await ask("make it more serene", design);
  expect(open().shownTheme().art).toEqual(design.art);
  session.undo();
  expect(open().shownTheme()).toEqual(before);
  expect(values.has("theme-settings")).toBe(false);
});

it("refuses a late drawing in Colors only and keeps the draft for a palette-only retry", async () => {
  const { ask, checkScene, store, session, sent, open } = device();
  const words = "An inlet at dusk";
  const pending = ask(words, design);
  store.chooseExtended(false);
  checkScene.mockImplementation((_, mode) => (mode === "dark" ? DRAW_FAILURE : undefined));

  await expect(pending).resolves.toEqual({ failure: DRAW_FAILURE });
  expect(checkScene.mock.calls).toEqual([
    [expect.objectContaining({ art: design.art }), "light"],
    [expect.objectContaining({ art: design.art }), "dark"],
  ]);
  expect(session.get()).toMatchObject({ question: words, failure: DRAW_FAILURE, turns: [] });
  expect(store.get().saved).toEqual([]);
  expect(open().get().saved).toEqual([]);

  await expect(ask(words, null)).resolves.toMatchObject({ saved: design.name });
  expect(sent).toHaveLength(1);
  expect(checkScene).toHaveBeenCalledTimes(2);
  const reopened = open();
  expect(reopened.get().extended).toBe(false);
  expect(reopened.shownTheme().name).toBe("Clawtrate");
  expect(reopened.get().saved).toMatchObject([
    { name: design.name, dark: { canvas: palette.dark.background } },
  ]);
  expect(reopened.get().saved[0]).not.toHaveProperty("art");
});

it("checks a late drawing in both appearances before saving it beside the plain theme", async () => {
  const { ask, checkScene, store, open } = device();
  const pending = ask("An inlet at dusk", design);
  store.chooseExtended(false);
  await expect(pending).resolves.toMatchObject({ saved: design.name });
  const reopened = open();
  const saved = reopened.get().saved[0];
  expect(saved?.art).toEqual(design.art);
  expect(checkScene.mock.calls).toEqual([
    [saved, "light"],
    [saved, "dark"],
  ]);
  expect(reopened.shownTheme().name).toBe("Clawtrate");
  expect(reopened.get().extended).toBe(false);
});

it("a failed drawing never reaches storage and retrying in Colors only keeps just its colours", async () => {
  const { store, sent, ask, checkScene, open } = device();
  checkScene.mockReturnValueOnce(DRAW_FAILURE);
  await expect(ask("an inlet", design)).resolves.toEqual({ failure: DRAW_FAILURE });
  expect(checkScene.mock.calls[0]?.[0]).toMatchObject({ art: design.art });
  expect(open().get().saved).toEqual([]);
  store.chooseExtended(false);
  await expect(ask("an inlet", null)).resolves.toHaveProperty("kept");
  expect(sent).toHaveLength(1);
  const saved = open().shownTheme();
  for (const field of ["art", "look", "scene", "layout"]) expect(saved).not.toHaveProperty(field);
});

it("Colors only asks for six colours without sharing or replacing the existing drawing", async () => {
  const { store, sent, ask, open } = device();
  await ask("an inlet", design);
  store.chooseExtended(false);
  await ask("warmer", { ...palette, dark: redrawn.dark });
  expect(sent[1]?.schema).toEqual(THEME_SCHEMA);
  expect(JSON.parse(sent[1]!.prompt.split("\n").at(-1)!)).toEqual(palette);
  expect(open().shownTheme()).toMatchObject({
    art: design.art,
    dark: { canvas: redrawn.dark.background },
  });
});

it("a palette edit merges the six checked roles without resetting custom roles the answer cannot set", async () => {
  const { store, ask, session, host, open } = device();
  const result = store.importTheme(
    JSON.stringify({
      version: 1,
      name: "Imported",
      art: design.art,
      colors: {
        ...palette.dark,
        raised: "#223355",
        muted: "#777777",
        warning: "#cc8800",
        error: "#ff1122",
      },
      variants: { light: palette.light },
    }),
  );
  expect(result.ok).toBe(true);
  const before = store.shownTheme();
  session.refine(host);
  await ask("make the accent warmer", {
    ...palette,
    ...interfaceDesign,
    dark: { ...palette.dark, accent: "#ffaa88" },
  });
  expect(open().shownTheme().dark).toEqual({ ...before.dark, accent: "#ffaa88" });
  expect(open().shownTheme().art).toEqual(before.art);
  session.undo();
  expect(open().shownTheme()).toEqual(before);
});

it("rejects unchecked art on save and drops it alone from an unfamiliar theme file", () => {
  const { store, values } = device();
  const theme = store.shownTheme();
  const invalid = {
    ...theme,
    art: { ...design.art, layers: [...design.art.layers, "image https://invalid.example"] },
  };
  const before = new Map(values);
  expect(() => store.saveTheme(invalid)).toThrow("Invalid theme drawing");
  expect(() => themeFileText(invalid, "dark")).toThrow("Invalid theme drawing");
  expect(values).toEqual(before);
  const file = JSON.parse(themeFileText(theme, "dark"));
  const read = readThemeFile(JSON.stringify({ ...file, art: invalid.art, scene: "night" }));
  expect(read).toMatchObject({ ok: true, scene: "night", dark: theme.dark });
  expect(read).not.toHaveProperty("art");
});

it("saves a late drawing separately with its proposed name and the original theme's interface", async () => {
  const { store, ask, open } = device();
  await ask("an inlet", design);
  const original = store.shownTheme();
  const pending = ask("add leaves to the drawing", { ...redrawn, name: "Autumn" });
  store.chooseTheme("ocean");
  const newer = store.shownTheme();
  await expect(pending).resolves.toMatchObject({ saved: "Autumn" });
  const reopened = open();
  expect(reopened.shownTheme()).toEqual(newer);
  expect(reopened.get().saved).toEqual([
    {
      ...original,
      id: expect.any(String),
      name: "Autumn",
      art: { ...redrawn.art, scatter: expect.any(Array) },
    },
    original,
  ]);
});

it("a generated wallpaper replaces the drawing in a gallery copy or an edit, and Undo restores its layers", async () => {
  const { ask, store, host, open } = device();
  await ask("an inlet", design);
  const before = store.shownTheme();
  const artwork = { wallpaper: "b".repeat(64), wallpaperContrast: "original" as const };
  const photo = { ...palette, artwork };
  const copy = host.saveAside!(photo, before);
  expect(copy).toHaveProperty("target");
  const gallery = open().get().saved;
  expect(gallery[0]).toMatchObject(artwork);
  expect(gallery[0]).not.toHaveProperty("art");
  expect(gallery[1]).toEqual(before);
  const result = host.refine(photo);
  if ("refused" in result) throw Error(result.refused);
  expect(open().shownTheme()).toMatchObject(artwork);
  expect(open().shownTheme()).not.toHaveProperty("art");
  result.undo();
  expect(open().shownTheme()).toEqual(before);
  expect(open().get().saved).toEqual(gallery);
});
