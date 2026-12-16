import { describe, expect, it, vi } from "vitest";
import type { ClawtrateBridge } from "@clawtrate/core";
import { createAppearanceStore } from "../src/appearance/store.ts";
import { createDesignerSession } from "../src/appearance/designer/session.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import { localThemeReply, themeChat, chatScope } from "../src/appearance/designer/theme-chat.ts";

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
  const invoke = vi.fn(async () => ({ answer: theme }));
  const session = createDesignerSession({ invoke: invoke as ClawtrateBridge["invoke"] });
  const run = (words: string) => localThemeReply(words, store, session);
  return { run, store, host, session, invoke, theme };
}

describe("Local theme commands", () => {
  it("only takes a whole saved name, list, undo or a mode, without asking an agent", () => {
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
      "reset",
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
  it("distinguishes an edit from a creation and restores each in turn", async () => {
    const { run, session, host, store, invoke } = setup();
    const choice = { subscription: "work", model: "sonnet" };
    session.type("Winter Sky");
    await session.ask(host, choice);
    const before = store.shownTheme();
    invoke.mockResolvedValueOnce({
      answer: { ...host.current(), dark: { ...host.current().dark, accent: "#f2bc75" } },
    });
    session.type("make the accent amber");
    await session.ask(host, choice);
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
    expect(run("undo")).toBe("You’re already at your first theme.");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(store.get().saved).toHaveLength(0);
  });
});

describe("Theme exchanges in this window", () => {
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
