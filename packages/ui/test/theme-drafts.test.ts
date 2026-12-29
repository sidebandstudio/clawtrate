// The real Appearance editors, with a local store and a picture read we can hold.
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ThemeDialog } from "../src/appearance/ThemeDialog.tsx";
import { ThemePanel } from "../src/appearance/ThemePanel.tsx";
import { createAppearanceStore, type AppearanceStore } from "../src/appearance/store.ts";
import { themePanel } from "../src/appearance/theme-panel.ts";
import { THEMES } from "../src/appearance/themes.ts";
import * as wallpaper from "../src/appearance/wallpaper.ts";
import { forgetSheets, keptSheet, sheetKey } from "../src/kept-sheets.ts";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
let store: AppearanceStore;
vi.mock("../src/appearance/store.ts", async (actual) => ({
  ...(await actual<object>()),
  appearanceStore: () => store,
  useAppearance: () => store.get(),
}));

const base = THEMES.find((theme) => theme.id === "iris")!;
let tree: Renderer;
beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  const data = new Map<string, string>();
  store = createAppearanceStore({
    read: (key) => data.get(key) ?? null,
    write: (key, value) => void (value === null ? data.delete(key) : data.set(key, value)),
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => null,
  });
  store.start();
});
afterEach(async () => {
  await act(() => tree?.unmount());
  themePanel.close();
  // The dialog's words are kept as it goes, under no engine.
  forgetSheets("");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const find = (kind: string) => tree.root.findAll((node) => node.type === kind)[0]!;
const change = (node: Instance, value: string) =>
  act(() => (node.props.onChange as (event: object) => void)({ target: { value } }));
const submit = () =>
  act(() => (find("form").props.onSubmit as (event: object) => void)({ preventDefault() {} }));

it("#7084: a theme with a photo holds its name and colors during Save and releases them on failure", async () => {
  const picture = Promise.withResolvers<Awaited<ReturnType<typeof wallpaper.loadWallpaper>>>();
  const read = vi.spyOn(wallpaper, "loadWallpaper").mockReturnValue(picture.promise);
  themePanel.open({ kind: "edit", theme: { ...base, wallpaper: "picture" } });
  await act(() => {
    tree = create(createElement(ThemePanel, {}));
  });
  const name = find("input");
  await change(name, "Tide");
  await submit();
  expect(read).toHaveBeenCalledOnce();
  expect(name.props.readOnly).toBe(true);
  const colors = () =>
    tree.root.findAll((node) => node.type === "input" && node.props.type === "color");
  expect(colors().map((node) => node.props.disabled)).toEqual([true, true]);
  // A color picker opened before Save may still send its last change.
  const before = colors()[0]!.props.value;
  await change(colors()[0]!, "#203040");
  expect(colors()[0]!.props.value).toBe(before);
  await act(() => picture.reject(new Error("Picture unavailable.")));
  expect(textOf(tree.root.findAllByProps({ role: "alert" })[0]!)).toContain("Picture unavailable.");
  expect(name.props.value).toBe("Tide");
  expect(name.props.readOnly).toBe(false);
  expect(colors().map((node) => node.props.disabled)).toEqual([false, false]);
});

const edited = '  {"version":1,"name":"Edited tide","colors":{"accent":"#abc"}}\n';
async function paste() {
  const onClose = vi.fn();
  await act(() => {
    tree = create(createElement(ThemeDialog, { onClose }));
  });
  await change(find("textarea"), edited);
  return onClose;
}

it("#7084: dropping a file that is not a theme leaves the edited text untouched", async () => {
  const closed = await paste();
  const drop = tree.root.findAllByProps({ "data-testid": "theme-drop" })[0]!;
  await act(async () => {
    (drop.props.onDrop as (event: object) => void)({
      preventDefault() {},
      dataTransfer: {
        types: ["Files"],
        files: [{ name: "list.json", size: 2, text: async () => "[]" }],
      },
    });
  });
  expect(textOf(tree.root.findAllByProps({ role: "alert" })[0]!)).toContain(
    "isn't a Clawtrate or VS Code theme file",
  );
  expect(find("textarea").props.value).toBe(edited);
  expect(closed).not.toHaveBeenCalled();
});

it("#7084: when 200 themes are saved, Import and apply keeps the edited text and shows the refusal in place", async () => {
  for (let i = 0; i < 200; i++) store.saveTheme({ ...base, id: "", name: `Sky ${i}` });
  expect(store.get().saved).toHaveLength(200);
  const closed = await paste();
  await submit();
  expect(closed).not.toHaveBeenCalled();
  expect(textOf(tree.root.findAllByProps({ role: "alert" })[0]!)).toContain(
    "you already have 200 themes",
  );
  expect(find("textarea").props.value).toBe(edited);
  expect(find("textarea").props.readOnly).toBe(false);
  expect(store.get().saved).toHaveLength(200);
});

const KEPT = sheetKey("", null, "import-theme");
/** Something else closes Settings, and Import theme is opened again. */
async function again() {
  await act(() => tree.unmount());
  const onClose = vi.fn();
  await act(() => {
    tree = create(createElement(ThemeDialog, { onClose }));
  });
  return onClose;
}
const press = (name: string) =>
  act(() =>
    (
      tree.root.findAll((node) => node.type === "button" && textOf(node) === name)[0]!.props
        .onClick as () => void
    )(),
  );

it("#7151: a pasted theme is there again after something else closed Settings, until it is imported", async () => {
  await paste();
  const closed = await again();
  expect(find("textarea").props.value).toBe(edited);
  await submit();
  expect(closed).toHaveBeenCalledOnce();
  expect(store.get().saved.map((theme) => theme.name)).toEqual(["Edited tide"]);
  expect(keptSheet(KEPT)).toBeNull();
  await again();
  expect(find("textarea").props.value).toBe("");
});

it("#7151: Cancel lets a pasted theme go, and so does an emptied field", async () => {
  await paste();
  await again();
  await press("Cancel");
  await again();
  expect(find("textarea").props.value).toBe("");
  await change(find("textarea"), edited);
  await change(find("textarea"), "");
  expect(keptSheet(KEPT)).toBeNull();
});

it("#7151: a theme refused by the import is still there after something else closed Settings", async () => {
  for (let i = 0; i < 200; i++) store.saveTheme({ ...base, id: "", name: `Sky ${i}` });
  const closed = await paste();
  await submit();
  expect(closed).not.toHaveBeenCalled();
  await again();
  expect(find("textarea").props.value).toBe(edited);
});
