import { fullDesign, interfaceDesign } from "../../../test/studio-design.ts";
import { describe, expect, it, vi } from "vitest";
import type { ClawtrateBridge } from "@clawtrate/core";
import { DEFAULT_LOOK } from "../src/appearance/theme-settings.ts";
import { createAppearanceStore } from "../src/appearance/store.ts";
import { createDesignerSession } from "../src/appearance/designer/session.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import {
  localThemeReply,
  themeChat,
  chatScope,
  exchangePositions,
  savedUndo,
} from "../src/appearance/designer/theme-chat.ts";

function setup() {
  const prefs = new Map<string, string>();
  const store = createAppearanceStore({
    read: (key) => prefs.get(key) ?? null,
    write: (key, value) => {
      if (value === null) prefs.delete(key);
      else prefs.set(key, value);
    },
    systemLight: () => false,
    onSystemChange: () => () => {},
    search: () => "",
    root: () => null,
  });
  const host = storeHost(store);
  const theme = { ...host.current(), name: "Winter Sky" };
  const invoke = vi.fn(async (): Promise<{ answer: unknown }> => ({
    answer: { ...theme, ...fullDesign },
  }));
  const session = createDesignerSession({ invoke: invoke as ClawtrateBridge["invoke"] });
  const answer = (words: string) => localThemeReply(words, store, session);
  const run = (words: string) => answer(words)?.reply;
  return { run, answer, store, host, session, invoke, theme };
}

describe("Local theme commands", () => {
  it("restores an adjusted copy from chat without undoing a later mode choice", () => {
    const { store, answer } = setup();
    store.chooseExtended(true);
    store.adjustTheme({ ...DEFAULT_LOOK, density: "airy" }, store.themeRevision());
    const copy = store.shownTheme();
    const back = answer("undo")!;
    expect(store.get().saved).toEqual([]);
    expect(back.undo?.available()).toBe(true);
    const mode = answer("light")!;
    back.undo!.run();
    expect(store.get().saved).toEqual([copy]);
    expect(store.shownTheme()).toBe(copy);
    expect(store.get().mode).toBe("light");
    mode.undo!.run();
    expect(store.shownTheme()).toBe(copy);
    expect(store.backTo()).toBe("new theme");
    store.undoPick();
    expect(store.get().saved).toEqual([]);
    expect(back.reply).toBe("Undid the new theme. Clawtrate is active.");
  });

  it("restores just the adjusted version and keeps an earlier mode Undo independent", () => {
    const { store, answer, host, theme } = setup();
    host.keep(theme);
    const original = store.shownTheme();
    const mode = answer("light")!;
    store.adjustTheme({ ...DEFAULT_LOOK, shape: "soft" }, store.themeRevision());
    const edited = store.shownTheme();
    mode.undo!.run();
    expect(store.shownTheme()).toBe(edited);
    expect(store.shownMode()).toBe("dark");
    const back = answer("undo")!;
    expect(store.shownTheme()).toBe(original);
    back.undo!.run();
    expect(store.get().saved).toEqual([edited]);
    expect(store.shownMode()).toBe("dark");
    expect(back.reply).toBe("Undid the theme edit. Winter Sky is active.");
  });

  it("cannot restore an adjusted version over a later edit or a missing original", () => {
    const { store, answer } = setup();
    store.chooseExtended(true);
    const adjust = (density: "airy" | "compact") =>
      store.adjustTheme({ ...DEFAULT_LOOK, density }, store.themeRevision());
    adjust("airy");
    adjust("compact");
    const back = answer("undo")!;
    expect(back.undo!.available()).toBe(true);
    store.undoPick();
    expect(back.undo!.available()).toBe(false);
    adjust("airy");
    const next = store.shownTheme();
    back.undo!.run();
    expect(store.get().saved).toEqual([next]);
  });

  it("only takes whole local commands and saved names, without asking an agent", () => {
    const { run, host, store, theme, invoke } = setup();
    host.keep(theme);
    store.chooseTheme("ocean");
    expect(run("list")).toBe(
      store
        .catalog()
        .map((t) => t.name)
        .join(" · "),
    );
    for (const words of [
      "Ocean",
      "winter",
      "switch to Winter Sky",
      "Winter Sky!",
      "Winter Sky but darker",
      "light mode",
      "dark blue",
      "undo that",
      "list themes",
      "reset the background",
      "help",
      "show my colors",
      "system\nblue",
    ]) {
      expect(run(words)).toBeUndefined();
    }
    expect(store.shownTheme().name).toBe("Ocean");
    expect(run("winter sky")).toBe("Winter Sky is active.");
    expect(run("light")).toBe("Winter Sky is in light mode.");
    expect(store.shownMode()).toBe("light");
    expect(run("dark")).toBe("Winter Sky is in dark mode.");
    expect(run("system")).toBe("Following your system appearance.");
    expect(store.get().mode).toBe("system");
    expect(invoke).not.toHaveBeenCalled();
  });
  it("names each change for its own Undo and names the theme reached by going back", async () => {
    const { answer, host, store, session } = setup();
    expect(answer("undo")).toEqual({ reply: "There's nothing to undo." });
    session.type("Winter Sky");
    await session.ask(host, { subscription: "work", model: "sonnet" });
    expect(savedUndo(store, session, session.get().turns[0]!.id).label).toBe(
      "Undo creating Winter Sky",
    );
    expect(answer("light")?.undo?.label).toBe("Undo light mode");
    expect(answer("dark")?.undo?.label).toBe("Undo dark mode");
    expect(answer("system")?.undo?.label).toBe("Undo following the system");
    expect(answer("reset")?.undo?.label).toBe("Undo reset");
    expect(answer("winter sky")?.undo?.label).toBe("Undo switching to Winter Sky");
    expect(answer("undo")?.undo?.label).toBe("Undo going back to Clawtrate");
    expect(answer("undo")?.undo?.label).toBe("Undo going back to Winter Sky");
  });
  it("offers no Undo for information, an unchanged selection or an empty history", () => {
    const { answer, store, invoke } = setup();
    for (const words of [
      "list",
      "current",
      "what is my current theme?",
      "reset",
      store.get().mode,
      "undo",
    ]) {
      expect(answer(words)).toEqual({ reply: expect.any(String) });
    }
    expect(answer("current")?.reply).toContain("for the sidebar and");
    expect(invoke).not.toHaveBeenCalled();
  });
  it("undoes just the chosen reply even across a later mode or saved theme switch", () => {
    const { answer, store, theme, host } = setup();
    host.keep(theme);
    const reset = answer("reset")!;
    expect(reset.reply).toBe("Restored Clawtrate. Your saved themes are still here.");
    const mode = answer("light")!;
    reset.undo!.run();
    expect(store.shownTheme().name).toBe("Winter Sky");
    expect(store.get().mode).toBe("light");
    expect(reset.undo!.available()).toBe(false);
    answer("reset");
    const pick = answer("winter sky")!;
    mode.undo!.run();
    expect(store.get().mode).toBe("dark");
    expect(store.shownTheme().name).toBe("Winter Sky");
    pick.undo!.run();
    expect(store.shownTheme().name).toBe("Clawtrate");
    expect(store.get().mode).toBe("dark");
  });
  it("reverses a mode Undo and keeps later choices when removing an earlier step", () => {
    const { answer, store } = setup();
    const light = answer("light")!;
    const dark = answer("dark")!;
    const system = answer("system")!;
    const undo = answer("undo")!;
    expect(store.get().mode).toBe("dark");
    expect(system.undo!.available()).toBe(false);
    undo.undo!.run();
    expect(store.get().mode).toBe("system");
    expect(undo.undo!.available()).toBe(false);
    light.undo!.run();
    expect(store.get().mode).toBe("system");
    system.undo!.run();
    expect(store.get().mode).toBe("dark");
    dark.undo!.run();
    expect(store.get().mode).toBe("dark");
    expect(store.picks()).toEqual([]);
  });
  it("replays an Extended switch independently of earlier and later chat mode picks", () => {
    const { store, answer } = setup();
    const light = answer("light")!;
    store.chooseExtended(true);
    light.undo!.run();
    expect(store.get()).toMatchObject({ extended: true, mode: "dark" });
    const back = answer("undo")!;
    expect(back.reply).toBe("Undid the appearance change. Clawtrate is active.");
    expect(store.get().extended).toBe(false);
    const mode = answer("system")!;
    back.undo!.run();
    expect(store.get()).toMatchObject({ extended: true, mode: "system" });
    mode.undo!.run();
    expect(store.get()).toMatchObject({ extended: true, mode: "dark" });
    store.undoPick();
    expect(store.get().extended).toBe(false);
  });
  it("keeps a mode reply reversible after another design takes over the header Undo", () => {
    const { host, theme, store, answer } = setup();
    const light = answer("light")!;
    host.keep(theme);
    expect(store.picks()).toHaveLength(0);
    expect(light.undo!.available()).toBe(true);
    const system = answer("system")!;
    light.undo!.run();
    expect(store.get().mode).toBe("system");
    system.undo!.run();
    expect(store.get().mode).toBe("dark");
    expect(store.shownTheme().name).toBe("Winter Sky");
  });
  it("brings back exactly the removed creation and its Studio turn, then preserves later mode changes", async () => {
    const { session, host, answer, store } = setup();
    session.type("Winter Sky");
    await session.ask(host, { subscription: "work", model: "sonnet" });
    const theme = store.shownTheme();
    const turn = session.get().turns[0]!;
    const create = savedUndo(store, session, turn.id);
    const undone = answer("undo")!;
    expect(undone.undo?.label).toBe("Undo going back to Clawtrate");
    expect(store.get().saved).toEqual([]);
    expect(create.available()).toBe(false);
    session.type("a new draft");
    const mode = answer("light")!;
    vi.spyOn(store, "restoreDesign").mockReturnValueOnce({ refused: "Gallery full" });
    expect(undone.undo!.run()).toBe("Gallery full");
    expect(undone.undo!.available()).toBe(true);
    expect(session.get().turns).toEqual([]);
    undone.undo!.run();
    expect(store.shownTheme()).toEqual(theme);
    expect(session.get().turns).toEqual([turn]);
    expect(session.get().question).toBe("a new draft");
    expect(create.available()).toBe(true);
    create.run();
    expect(store.get().saved).toEqual([]);
    expect(store.get().mode).toBe("light");
    mode.undo!.run();
    expect(store.get().mode).toBe("dark");
    expect(store.shownTheme().name).toBe("Clawtrate");
  });
  it("removes switches to an undone creation without losing the intervening choice", async () => {
    const { store, host, session, answer } = setup();
    session.type("Winter Sky");
    await session.ask(host, { subscription: "work", model: "sonnet" });
    const creation = savedUndo(store, session, session.get().turns[0]!.id);
    store.chooseTheme("ocean");
    const switchBack = answer("winter sky")!;
    creation.run();
    expect(store.shownTheme().name).toBe("Ocean");
    expect(switchBack.undo!.available()).toBe(false);
    expect(store.get().saved).toEqual([]);
  });
  it("distinguishes an edit from a creation and restores each in turn", async () => {
    const { run, answer, session, host, store, invoke } = setup();
    const choice = { subscription: "work", model: "sonnet" };
    session.type("Winter Sky");
    await session.ask(host, choice);
    const before = store.shownTheme();
    invoke.mockResolvedValueOnce({
      answer: {
        ...host.current(),
        ...interfaceDesign,
        dark: { ...host.current().dark, accent: "#f2bc75" },
      },
    });
    session.type("make the accent amber");
    await session.ask(host, choice);
    expect(store.shownTheme().dark.accent).toBe("#f2bc75");
    const edit = answer("undo")!;
    expect(edit.reply).toBe("Undid the theme edit. Winter Sky is active.");
    expect(store.shownTheme()).toEqual(before);
    edit.undo!.run();
    expect(store.shownTheme().dark.accent).toBe("#f2bc75");
    expect(run("undo")).toBe("Undid the theme edit. Winter Sky is active.");
    expect(store.shownTheme()).toEqual(before);
    expect(run("undo")).toBe("Undid the new theme. Clawtrate is active.");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("undo follows Studio's actual mode, theme and creation history in order", async () => {
    const { run, session, host, store, invoke } = setup();
    const before = store.shownTheme().name;
    session.type("wintry");
    await session.ask(host, { subscription: "work", model: "sonnet" });
    store.chooseTheme("ocean");
    run("light");
    expect(run("undo")).toBe("Undid the appearance change. Ocean is active.");
    expect(run("undo")).toBe("Undid the theme switch. Winter Sky is active.");
    expect(run("undo")).toBe("Undid the new theme. " + before + " is active.");
    expect(run("undo")).toBe("There's nothing to undo.");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(store.get().saved).toHaveLength(0);
  });
});

describe("Theme exchanges in this window", () => {
  it("keeps the bot reply between two exchanges when a transcript reload replaces row ids", () => {
    const chat = themeChat({});
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(100);
      const first = chat.begin("chat", "old", "/theme fog");
      now.mockReturnValue(200);
      chat.begin("chat", "bot", "/theme light")({ reply: "Light" });
      first({ reply: "Fog" });
    } finally {
      now.mockRestore();
    }
    for (const prefix of ["", "new-"]) {
      const positions = exchangePositions(
        [
          { id: prefix + "old", timestamp: 90 },
          { id: prefix + "bot", timestamp: 150 },
        ],
        chat.get(),
      );
      expect(positions.get(1)?.map((t) => t.text)).toEqual(["/theme fog"]);
      expect(positions.get(2)?.map((t) => t.text)).toEqual(["/theme light"]);
    }
    const same = exchangePositions(
      [
        { id: "old", timestamp: 100 },
        { id: "bot", timestamp: 100 },
      ],
      chat.get(),
    );
    expect(same.get(1)?.[0]?.text).toBe("/theme fog");
  });
  it("bounds local history and never redirects a late answer to a newer command", () => {
    const chat = themeChat({});
    const scope = chatScope("engine:a", "task1");
    const first = chat.begin(scope, null, "/theme fog");
    for (let i = 0; i < 64; i++) chat.begin(scope, null, "/theme list")({ reply: "Clawtrate" });
    first({ reply: "Fog" });
    expect(chat.get()).toHaveLength(64);
    expect(chat.get().every((t) => t.reply === "Clawtrate")).toBe(true);
  });
  it("finishes in the same chat after switching tasks, isolated by engine and window", () => {
    const bridge = {};
    const chat = themeChat(bridge);
    const scope = chatScope("engine:a", "task1");
    const finish = chat.begin(scope, "first", "/theme fog");
    expect(chat.get()).toMatchObject([{ scope, after: "first", text: "/theme fog" }]);
    const other = chat.begin(chatScope("engine:b", "task1"), null, "/theme light");
    other({ reply: "Light" });
    finish({ reply: "Fog" });
    expect(
      themeChat(bridge)
        .get()
        .filter((t) => t.scope === scope),
    ).toMatchObject([{ reply: "Fog" }]);
    expect(chat.get().filter((t) => t.scope === chatScope("engine:a", "task2"))).toHaveLength(0);
    expect(themeChat({}).get()).toEqual([]);
  });
});

it("typed Undo after a manual edit keeps the newer name and colors", async () => {
  const { session, host, store, answer } = setup();
  session.type("Winter Sky");
  await session.ask(host, { subscription: "work", model: "sonnet" });
  const original = store.shownTheme();
  const undo = savedUndo(store, session, session.get().turns[0]!.id);
  store.saveTheme({
    ...original,
    name: "Winter Sky Edited",
    dark: { ...original.dark, accent: "#aabbcc" },
  });
  expect(undo.available()).toBe(false);
  const actual = answer("undo");
  expect({ names: store.get().saved.map((t) => t.name), reply: actual?.reply }).toEqual({
    names: ["Winter Sky Edited"],
    reply: "There's nothing to undo.",
  });
});
it("undoing a reset Undo after a new creation preserves the new theme", async () => {
  const { session, host, store, answer, theme } = setup();
  host.keep({ ...theme, name: "Start" });
  answer("reset");
  const back = answer("undo")!;
  session.type("Winter Sky");
  await session.ask(
    host,
    { subscription: "work", model: "sonnet" },
    { words: "Winter Sky", fresh: true },
  );
  expect(store.shownTheme().name).toBe("Winter Sky");
  expect(back.undo?.available()).toBe(false);
  back.undo!.run();
  expect(store.shownTheme().name).toBe("Winter Sky");
});

it("a manual color edit after a refinement survives typed Undo and stale buttons", async () => {
  const { session, host, store, answer, invoke } = setup();
  const choice = { subscription: "work", model: "sonnet" };
  session.type("Winter Sky");
  await session.ask(host, choice);
  const creation = savedUndo(store, session, session.get().turns[0]!.id);
  invoke.mockResolvedValueOnce({
    answer: {
      ...host.current(),
      ...interfaceDesign,
      dark: { ...host.current().dark, accent: "#f2bc75" },
    },
  });
  session.type("make the accent amber");
  await session.ask(host, choice);
  const refined = store.shownTheme();
  expect(refined.dark.accent).toBe("#f2bc75");
  expect(creation.available()).toBe(false);
  const edit = session.get().turns.at(-1)!;
  store.saveTheme({ ...refined, dark: { ...refined.dark, accent: "#aabbcc" } });
  const manual = store.shownTheme();
  expect(answer("undo")).toEqual({ reply: "There's nothing to undo." });
  creation.run();
  session.undoTurn(edit.id);
  session.undo();
  expect(store.shownTheme()).toBe(manual);
  expect(store.get().saved).toEqual([manual]);
});

it("restoring an undone creation expires after a new theme is saved", async () => {
  const { session, host, store, answer, theme } = setup();
  session.type("Winter Sky");
  await session.ask(host, { subscription: "work", model: "sonnet" });
  const undo = answer("undo")!.undo!;
  expect(undo.available()).toBe(true);
  host.keep({ ...theme, name: "Spring" });
  expect(undo.available()).toBe(false);
  undo.run();
  expect(store.get().saved.map((t) => t.name)).toEqual(["Spring"]);
});
