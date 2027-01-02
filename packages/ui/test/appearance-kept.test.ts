// The appearance store's saves, read back: a change storage didn't keep still applies in the
// window, for this session, and the person is told so, until a later change is kept with
// everything else; and two windows on one device, each its own store over the same storage, where
// each saved change carries a stamp the other window follows once.
import { fullDesign, scriptedAnswer } from "./studio-design.ts";
import {
  initialAccountsState,
  initialState,
  type AgentAskEnd,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { hapticsFrom } from "../src/haptics.ts";
import { askFromCard, DesignerCard } from "../src/appearance/designer/ThemeDesigner.tsx";
import type { ThemeColours, ThemeDesignerHost } from "../src/appearance/designer/host.ts";
import { artworkSchema, THEME_SCHEMA } from "../src/appearance/designer/answer.ts";
import { imagePlan } from "../src/appearance/designer/image-plan.ts";
import { artworkChoice, type ArtworkChoice } from "../src/appearance/designer/illustration.ts";
import {
  createDesignerSession,
  designerSession,
  SELECTION_CHANGED,
  undoable,
} from "../src/appearance/designer/session.ts";
import { designerProgress } from "../src/appearance/designer/progress.ts";
import { localThemeReply } from "../src/appearance/designer/theme-chat.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import {
  copyStem,
  createAppearanceStore,
  SESSION_LINE,
  type AppearanceHost,
  type KeptTheme,
  type AppearanceStore,
} from "../src/appearance/store.ts";

import { DEFAULT_LOOK, LOOK_FIELDS, themeSettings } from "../src/appearance/theme-settings.ts";
import { landscape } from "../src/appearance/landscape.ts";
import { checkScene as readableScene, hasScene } from "../src/appearance/scene.ts";
import { readSavedThemes, readThemeFile, themeFileText } from "../src/appearance/theme-file.ts";
import { fileKind } from "../src/appearance/theme-import.ts";
import { readDrawing } from "../src/appearance/designer/drawing.ts";
import { DEFAULT_LAYOUT } from "../src/appearance/layout.ts";
import type { Mode } from "../src/appearance/colour.ts";
import { DEFAULT_THEME_ID, THEMES, type Theme } from "../src/appearance/themes.ts";
const STAMP = "appearance-stamp";
const ART = readDrawing(fullDesign.art)!;

/** What a write does when the test says it fails: throws, or keeps something else. */
type Failure = "throw" | "other";

/** What a write passes through when the test says it fails; undefined lets it be. */
type Rule = (key: string, value: string | null) => Failure | undefined;

/**
 * One device's storage, shared by its windows. Each window reads its own copy, as a browser
 * window does: its own writes go into it and into storage, and another window's reach it, with
 * that window's storage event, only when the test delivers them. So a window that hasn't been
 * delivered another's writes saves without having heard of them.
 */
function device(start: Record<string, string> = {}) {
  const storage = new Map(Object.entries(start));
  const windows: { heard: string[] }[] = [];
  let failing: Rule | null = null;
  return {
    storage,
    /** Each write after this passes through `rule`; null puts writes right again. */
    fail(rule: Rule | null) {
      failing = rule;
    },
    /** A window of the app; `search` is its address bar's query, as the gallery's scenes give one. */
    window(search = "") {
      const me = { heard: [] as string[] };
      windows.push(me);
      const copy = new Map(storage);
      let own: Rule | null = null;
      const style = new Map<string, string>();
      const dataset: Record<string, string | undefined> = {};
      const listeners = new Set<(key: string | null) => void>();
      const set = (map: Map<string, string>, key: string, value: string | null) => {
        if (value === null) map.delete(key);
        else map.set(key, value);
      };
      const host: AppearanceHost = {
        read: (key) => copy.get(key) ?? null,
        write(key, value) {
          const how = (own ?? failing)?.(key, value);
          if (how === "throw") throw new Error("The quota has been exceeded.");
          // Something else kept: a value with a space after it, or a removal that left it there.
          const kept =
            how === "other" ? (value === null ? (storage.get(key) ?? null) : `${value} `) : value;
          set(storage, key, kept);
          set(copy, key, kept);
          for (const other of windows) if (other !== me) other.heard.push(key);
        },
        onStored(listener) {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        search: () => search,
        systemLight: () => false,
        onSystemChange: () => () => {},
        root: () => ({
          dataset,
          style: {
            setProperty: (name, value) => void style.set(name, value),
            removeProperty: (name) => void style.delete(name),
          },
        }),
      };
      const store = createAppearanceStore(host);
      store.start();
      let changes = 0;
      store.subscribe(() => (changes += 1));
      return {
        host,
        store,
        style,
        dataset,
        changes: () => changes,
        /** Every write another window made since the last delivery, heard in order. */
        deliver() {
          // Each event brings what storage holds for its key, never an older value over a newer.
          for (const key of me.heard.splice(0)) {
            set(copy, key, storage.get(key) ?? null);
            for (const listener of listeners) listener(key);
          }
        },
        /** One storage event for `key`, with this window's copy as storage is now. */
        hear(key: string | null) {
          copy.clear();
          for (const [each, value] of storage) copy.set(each, value);
          for (const listener of listeners) listener(key);
        },
        /** This window's copy as storage is now, with no event heard: a save then reads it. */
        sync() {
          copy.clear();
          for (const [each, value] of storage) copy.set(each, value);
        },
        /** This window's writes pass through `rule` (over the device's); null puts them back. */
        fail(rule: Rule | null) {
          own = rule;
        },
      };
    },
  };
}

/** What a new window on this device would open on: what storage holds, read as at launch. */
const openedStore = (storage: Map<string, string>) =>
  createAppearanceStore({
    read: (key) => storage.get(key) ?? null,
    write: () => {},
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => null,
  });
const opened = (storage: Map<string, string>) => openedStore(storage).get();
/** A host that reads `storage`, with `search` in its address bar, and writes nothing. */
const openedHost = (storage: Map<string, string>, search = ""): AppearanceHost => ({
  read: (key) => storage.get(key) ?? null,
  write: () => {},
  search: () => search,
  systemLight: () => false,
  onSystemChange: () => () => {},
  root: () => null,
});

const SIX: ThemeColours = {
  background: "#0e1a26",
  sidebar: "#0a131c",
  accent: "#e0b040",
  messages: "#e0b040",
  text: "#f2f2f0",
  secondary: "#4080c0",
};
const LIGHT_SIX: ThemeColours = {
  ...SIX,
  background: "#f7f4ec",
  sidebar: "#efe9dc",
  text: "#1a1a1a",
};
const DRAFT = { name: "Harbour", light: LIGHT_SIX, dark: SIX };
const THEME_FILE = JSON.stringify({
  version: 1,
  name: "Dune",
  appearance: "dark",
  colors: { background: "#2a2118", accent: "#d08a3c" },
});

/** A device with one saved theme in use, made before anything fails. */
function withHarbour() {
  const here = device();
  const page = here.window();
  const made = page.store.keepDraft(DRAFT);
  if (!made.ok) throw new Error(made.line);
  return { here, page, harbour: made.theme };
}

/**
 * The same, with a picture of its own (its own scene): Adjust is offered only for such a theme, so
 * its checks start here. A colors-only theme has nothing for Adjust to frame.
 */
function withPictured() {
  const { here, page, harbour: plain } = withHarbour();
  const made = page.store.saveTheme({ ...plain, scene: "harbor" });
  if ("refused" in made) throw new Error(made.refused);
  return { here, page, harbour: made.theme };
}

/** A bridge whose questions wait until the test answers them. */
function heldBridge() {
  const waiting: ((end: AgentAskEnd) => void)[] = [];
  const invoke = vi.fn((command: BridgeCommand) => {
    if (command.type === "askAgent")
      return new Promise((resolve) =>
        waiting.push((end) => resolve(scriptedAnswer(command.schema, end))),
      );
    return Promise.resolve(undefined);
  });
  return {
    bridge: { invoke } as unknown as ClawtrateBridge,
    answer: (end: AgentAskEnd) => waiting.shift()!(end),
  };
}

const CHOICE = { subscription: "claude", model: "sonnet" };

/** A designer on `store` that asks once and is answered with `answer`. */
async function designed(store: AppearanceStore, words: string, answer: unknown, fresh = false) {
  const { bridge, answer: reply } = heldBridge();
  const session = createDesignerSession(bridge);
  const host = storeHost(store);
  return { session, host, end: await ask(session, host, words, answer, reply, fresh) };
}

function ask(
  session: ReturnType<typeof createDesignerSession>,
  host: ReturnType<typeof storeHost>,
  words: string,
  answer: unknown,
  reply: (end: AgentAskEnd) => void,
  fresh = false,
) {
  const asking = session.ask(host, CHOICE, { words, fresh });
  reply({ answer } as AgentAskEnd);
  return asking;
}

describe("a late Studio reply", () => {
  for (const action of [
    "switch Extended off in another window",
    "switch to a saved theme",
    "switch away and back",
    "switch to light mode",
    "edit the same theme",
    "delete and restore the theme",
    "save in another window",
    "save before the storage event",
    "switch, edit, delete and save from another window",
    "switch during New",
  ] as const) {
    it(`keeps the latest choice and saved colours when you ${action}`, async () => {
      const { here, page, harbour } = withHarbour();
      const { store } = page;
      const spare = store.keepDraft({ ...DRAFT, name: "Sky" });
      if (!spare.ok) throw new Error(spare.line);
      const made = store.keepDraft({ ...DRAFT, name: "Dawn" }, undefined, { designed: true });
      if (!made.ok) throw new Error(made.line);
      const other = here.window();
      const { bridge, answer } = heldBridge();
      const session = createDesignerSession(bridge);
      const host = storeHost(store);
      if (action === "switch during New") session.startNew(host);
      session.type("a copper accent");
      const asking = session.ask(host, CHOICE);
      expect(session.get().asking).toBe(true);

      const edit = () => {
        const theme = store.shownTheme();
        store.saveTheme({ ...theme, dark: { ...theme.dark, accent: "#aabbcc" } });
      };
      const saveElsewhere = () => {
        other.deliver();
        expect(other.store.keepDraft({ ...DRAFT, name: "Dusk" }).ok).toBe(true);
        if (action === "save before the storage event") page.sync();
        else page.deliver();
      };
      switch (action) {
        case "switch Extended off in another window":
          other.store.chooseExtended(false);
          page.deliver();
          break;
        case "switch to a saved theme":
        case "switch during New":
          store.chooseTheme(harbour.id);
          break;
        case "switch away and back":
          store.chooseTheme(harbour.id);
          store.chooseTheme(made.theme.id);
          break;
        case "switch to light mode":
          store.chooseMode("light");
          break;
        case "edit the same theme":
          edit();
          break;
        case "delete and restore the theme":
          store.restoreTheme(store.deleteTheme(made.theme.id)!);
          break;
        case "save in another window":
        case "save before the storage event":
          saveElsewhere();
          break;
        case "switch, edit, delete and save from another window":
          store.chooseTheme(harbour.id);
          edit();
          store.deleteTheme(spare.theme.id);
          saveElsewhere();
          break;
      }
      const before = new Map(here.storage);
      answer({ answer: { ...DRAFT, dark: { ...SIX, accent: "#dd7722" } } });
      const result = await asking;
      page.deliver();
      const previous = opened(before);
      const added = store.get().saved[0]!;
      expect(added.dark.accent).toBe("#dd7722");
      expect(store.get()).toEqual({ ...previous, saved: [added, ...previous.saved] });
      expect(opened(here.storage)).toEqual(store.get());
      expect(result).toEqual({ saved: added.name, turn: 1 });
      expect(session.get()).toMatchObject({
        asking: false,
        note: SELECTION_CHANGED,
        kept: [],
        turns: [{ target: added.id, text: "a copper accent", name: added.name }],
      });
    });
  }
});

describe("F-786: a save that storage doesn't keep", () => {
  it("applies a theme in the window for this session, and leaves storage and other windows as they were", () => {
    const here = device();
    const page = here.window();
    const other = here.window();
    page.store.chooseTheme("ocean");
    other.deliver();
    const before = new Map(here.storage);
    here.fail((key) => (key === "saved-themes" ? "throw" : undefined));
    const made = page.store.keepDraft(DRAFT);
    expect(made).toMatchObject({ ok: true, kept: false, theme: { name: "Harbour" } });
    if (!made.ok) return;
    // In use here, as if kept.
    expect(page.store.get()).toMatchObject({ light: made.theme.id, dark: made.theme.id });
    expect(page.dataset.palette).toBe(made.theme.id);
    expect(page.store.unkept()).toBe(true);
    // Nothing of it is in storage, no stamp either, and the other window never hears of it.
    expect(here.storage).toEqual(before);
    other.deliver();
    expect(other.dataset.palette).toBe("ocean");
    expect(other.changes()).toBe(1);
  });

  it("does the same when a write seems to work but storage keeps something else", () => {
    const { here, page, harbour } = withHarbour();
    const before = new Map(here.storage);
    let once = true;
    here.fail((key) => {
      if (key !== "saved-themes" || !once) return undefined;
      once = false;
      return "other";
    });
    const renamed = page.store.saveTheme({ ...harbour, name: "Harbour night" });
    expect(renamed).toMatchObject({ kept: false });
    expect(page.store.get().saved.map((theme) => theme.name)).toEqual(["Harbour night"]);
    // What storage was left holding is put back, so a restart opens on what was kept.
    expect(here.storage).toEqual(before);
    expect(opened(here.storage).saved.map((theme) => theme.name)).toEqual(["Harbour"]);
  });

  it("takes a theme away in the window when storage won't let it go", () => {
    const { here, page, harbour } = withHarbour();
    here.fail((key, value) => (key === "saved-themes" && value === "[]" ? "throw" : undefined));
    expect(page.store.deleteTheme(harbour.id)).toMatchObject({ kept: false });
    expect(page.store.get()).toMatchObject({ saved: [], light: "clawtrate", dark: "clawtrate" });
    expect(opened(here.storage).saved).toEqual([harbour]);
  });

  it("says so for every kind of save, whether storage throws or keeps something else", () => {
    type Try = [
      what: string,
      save: (store: AppearanceStore, id: string, before: KeptTheme | null) => boolean,
      /** Done while storage still works. */
      first?: (store: AppearanceStore, id: string) => KeptTheme | null,
    ];
    const tries: Try[] = [
      [
        "a theme kept",
        (store) => {
          const done = store.keepDraft({ ...DRAFT, name: "New" });
          return done.ok && done.kept;
        },
      ],
      [
        "a theme edited",
        (store, id) => {
          const edited = store.saveTheme({ ...store.shownTheme(), id, name: "Night" });
          if ("refused" in edited) throw new Error(edited.refused);
          return edited.kept;
        },
      ],
      [
        "a theme imported",
        (store) => {
          const done = store.importTheme(THEME_FILE);
          return done.ok && done.kept;
        },
      ],
      ["a theme duplicated", (store, id) => store.duplicateTheme(id) !== null && !store.unkept()],
      ["a theme deleted", (store, id) => store.deleteTheme(id)!.kept],
      [
        "a delete undone",
        (store, _id, undo) => store.restoreTheme(undo!) === true,
        (store, id) => store.deleteTheme(id),
      ],
      ["a theme picked in the gallery", (store) => store.chooseTheme("ember")],
      ["a theme used for one appearance", (store) => store.chooseTheme("ember", "dark")],
      ["a mode chosen", (store) => store.chooseMode("light")],
      ["your messages' fill", (store) => store.chooseBubbles("neutral")],
    ];
    for (const how of ["throw", "other"] as const)
      for (const [what, save, first] of tries) {
        const label = `${what}, ${how}`;
        const { here, page, harbour } = withHarbour();
        const prepared = first?.(page.store, harbour.id) ?? null;
        const other = here.window();
        const before = new Map(here.storage);
        let once = true;
        here.fail(() => {
          if (how === "throw") return "throw";
          if (!once) return undefined;
          once = false;
          return "other";
        });
        const shown = page.store.get();
        expect(save(page.store, harbour.id, prepared), label).toBe(false);
        expect(page.store.unkept(), label).toBe(true);
        // Applied here, not in storage, and no other window hears of it.
        expect(page.store.get(), label).not.toEqual(opened(here.storage));
        expect(page.store.get(), label).not.toBe(shown);
        expect(here.storage, label).toEqual(before);
        other.deliver();
        expect(other.changes(), label).toBe(0);
      }
  });

  it("keeps everything with the next change storage keeps, and the other window follows it all", () => {
    const here = device();
    const page = here.window();
    const other = here.window();
    here.fail((key) => (key === "saved-themes" ? "throw" : undefined));
    const made = page.store.keepDraft(DRAFT);
    page.store.chooseMode("light");
    expect(page.store.unkept()).toBe(true);
    here.fail(null);
    expect(page.store.chooseBubbles("neutral")).toBe(true);
    expect(page.store.unkept()).toBe(false);
    expect(opened(here.storage)).toEqual(page.store.get());
    other.deliver();
    expect(other.store.get()).toEqual(page.store.get());
    expect(made.ok && other.dataset.palette).toBe(made.ok && made.theme.id);
  });

  it("is a change each time: nothing to change says nothing, even with changes held", () => {
    const here = device();
    const page = here.window();
    here.fail(() => "throw");
    expect(page.store.chooseTheme("ember")).toBe(false);
    expect(page.store.chooseTheme("ocean")).toBe(false);
    // Already in use: no change, so nothing more to say.
    expect(page.store.chooseTheme("ocean")).toBe(true);
    // Each pick applied is a step to take back, kept or not.
    expect(page.store.picks()).toHaveLength(2);
    expect(page.store.undoPick()).toBe(false);
    expect(page.store.shownTheme().id).toBe("ember");
  });

  it("gives the designer's result for this session, with Undo, until storage keeps it", async () => {
    const here = device();
    const page = here.window();
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    const host = storeHost(page.store);
    here.fail((key) => (key === "saved-themes" ? "throw" : undefined));
    expect(await ask(session, host, "midnight", DRAFT, answer)).toMatchObject({
      kept: { name: "Harbour", session: true },
    });
    expect(session.get().turns.map((turn) => turn.reply)).toEqual([
      "Created Harbour for this session.",
    ]);
    expect(page.store.shownTheme()).toMatchObject({ name: "Harbour", saved: true });
    expect(undoable(session.get())).toHaveLength(1);

    // Refined while storage still refuses: the same theme, for this session.
    await ask(
      session,
      host,
      "warmer sidebar",
      { ...DRAFT, dark: { ...SIX, sidebar: "#3a2010" } },
      answer,
    );
    expect(session.get().turns.at(-1)?.reply).toBe("Updated Harbour for this session.");
    expect(page.store.shownTheme().dark.sidebar).toBe("#3a2010");

    // Its Undo applies here too, and says it is for this session, to the card and to `/theme`.
    const turn = session.get().kept.at(-1)!.turn;
    expect(session.undoTurn(turn)).toBe(SESSION_LINE);
    // Said quietly: it worked, for this session; it is not an error.
    expect(session.get()).toMatchObject({ note: SESSION_LINE, failure: "" });
    expect(page.store.shownTheme().dark.sidebar).toBe(SIX.sidebar);

    // Storage works again: the next theme is saved, with the theme before it.
    here.fail(null);
    await ask(session, host, "dawn", { ...DRAFT, name: "Dawn" }, answer, true);
    expect(session.get().turns.at(-1)?.reply).toBe("Created and saved Dawn.");
    expect(opened(here.storage).saved.map((theme) => theme.name)).toEqual(["Dawn", "Harbour"]);
  });

  it("counts and marks a theme as saved only once storage keeps it", () => {
    const here = device();
    const page = here.window();
    here.fail(() => "throw");
    const made = page.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    // In use here, but not saved: not counted, no mark.
    expect(page.store.get().saved).toEqual([made.theme]);
    expect(page.store.keeps(made.theme.id)).toBe(false);
    here.fail(null);
    page.store.chooseBubbles("neutral");
    expect(page.store.keeps(made.theme.id)).toBe(true);
    // A built-in theme is never one storage keeps.
    expect(page.store.keeps("ocean")).toBe(false);
  });

  it("says an Undo for this session quietly in the card, never as an error", () => {
    const { bridge } = heldBridge();
    const state: ClawtrateState = {
      ...initialState,
      accounts: {
        ...initialAccountsState,
        status: "ready",
        accounts: [
          {
            id: "claude:claude",
            provider: "claude",
            label: "Default",
            title: "Your Claude plan",
            subscription: "claude",
            type: null,
            status: "ok",
            expiresAt: null,
            kind: "subscription",
            made: null,
            keptBy: null,
            logoutSupported: false,
          },
        ] as ClawtrateState["accounts"]["accounts"],
        models: [
          {
            provider: "claude",
            id: "sonnet",
            name: "Sonnet",
            available: true,
            levels: [],
            defaultLevel: null,
          },
        ] as ClawtrateState["accounts"]["models"],
      },
    };
    const full = Object.assign(bridge, { getState: () => state, subscribe: () => () => {} });
    designerSession(full).tell(SESSION_LINE);
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: full,
        children: createElement(DesignerCard, {
          host: storeHost(device().window().store),
          listed: { subscriptions: ["claude"] },
        }),
      }),
    );
    expect(html).toContain(`<p role="status" class="td-none">${SESSION_LINE}</p>`);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("td-error");
  });
});

describe("F-786: two windows on one device", () => {
  it("paints in the other window a theme kept in one, once, without opening again", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const made = a.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    expect(b.dataset.palette).toBe("clawtrate");
    b.deliver();
    expect(b.store.get()).toEqual(a.store.get());
    expect(b.style).toEqual(a.style);
    expect(b.dataset.palette).toBe(made.theme.id);
    expect(b.changes()).toBe(1);
  });

  it("follows a refinement made by the designer in the other window", async () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    const host = storeHost(a.store);
    await ask(session, host, "midnight", DRAFT, answer);
    b.deliver();
    const before = new Map(b.style);
    const refined = await ask(
      session,
      host,
      "darker sidebar",
      { ...DRAFT, dark: { ...SIX, sidebar: "#05080f" } },
      answer,
    );
    expect(refined).toMatchObject({ kept: { name: "Harbour" } });
    b.deliver();
    expect(b.style).not.toEqual(before);
    expect(b.style).toEqual(a.style);
    expect(b.store.shownTheme()).toEqual(a.store.shownTheme());
    expect(b.changes()).toBe(2);
  });

  it("applies the same change once, however often it is heard", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("ocean");
    b.deliver();
    b.hear(STAMP);
    b.hear(STAMP);
    b.hear(null);
    expect(b.changes()).toBe(1);
    expect(b.dataset.palette).toBe("ocean");
  });

  it("never lets an older change heard late put back what a newer one did", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("ocean");
    const older = new Map(here.storage);
    a.store.chooseTheme("ember");
    b.deliver();
    expect(b.dataset.palette).toBe("ember");
    const seen = b.changes();
    // The older change arrives after the newer one: storage holds it, and its event is heard.
    here.storage.clear();
    for (const [key, value] of older) here.storage.set(key, value);
    b.hear(STAMP);
    expect(b.dataset.palette).toBe("ember");
    expect(b.changes()).toBe(seen);
  });

  it("applies a theme set again after another one, each time", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("ocean");
    b.deliver();
    b.store.chooseTheme("ember");
    a.deliver();
    expect(a.dataset.palette).toBe("ember");
    a.store.chooseTheme("ocean");
    b.deliver();
    expect(b.dataset.palette).toBe("ocean");
    expect(b.changes()).toBe(3);
  });

  it("reads another window's change through the launch checks, and ignores a stamp it can't read", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("ocean");
    b.deliver();
    const painted = new Map(b.style);
    // A record whose colours aren't this code's own, put in storage with a newer stamp.
    here.storage.set(
      "saved-themes",
      JSON.stringify([
        {
          id: "custom-0123456789abcdef",
          name: "Bad",
          light: { background: "url(https://example.com/x)" },
          dark: {},
        },
      ]),
    );
    here.storage.set(STAMP, JSON.stringify({ n: Date.now() + 60_000, w: "ffffffffffffffff" }));
    b.hear(STAMP);
    expect(b.store.get().saved).toEqual([]);
    expect(b.dataset.palette).toBe("ocean");
    expect(b.style).toEqual(painted);
    for (const value of b.style.values()) expect(value).not.toContain("url(");
    // A stamp that isn't one this code writes: nothing is read for it.
    here.storage.set("themes", JSON.stringify({ light: "ember", dark: "ember" }));
    for (const stamp of [
      '{"n":"9","w":"ffffffffffffffff"}',
      '{"n":99999999999999,"w":"not a window"}',
      `{"n":99999999999999,"w":"${"f".repeat(16)}","pad":"${"x".repeat(200)}"}`,
      "[1]",
      "nope",
    ]) {
      here.storage.set(STAMP, stamp);
      b.hear(STAMP);
      expect(b.dataset.palette, stamp).toBe("ocean");
    }
  });

  it("falls back to the default where the other window deleted the theme in use", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const made = a.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    b.deliver();
    expect(b.dataset.palette).toBe(made.theme.id);
    a.store.deleteTheme(made.theme.id);
    b.deliver();
    expect(b.store.get()).toMatchObject({ saved: [], light: "clawtrate", dark: "clawtrate" });
    expect(b.dataset.palette).toBe("clawtrate");
    expect(b.style.size).toBe(0);
  });

  it("clears picks in the other window for a theme changed there, and keeps them for your messages' fill", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    b.store.chooseTheme("ocean");
    a.deliver();
    a.store.chooseBubbles("neutral");
    b.deliver();
    expect(b.store.picks()).toHaveLength(1);
    a.store.chooseTheme("ember");
    b.deliver();
    expect(b.store.picks()).toEqual([]);
  });

  for (const action of ["edits", "removes"])
    it(`clears picks when another window ${action} a theme without changing the selection`, () => {
      const here = device();
      const a = here.window();
      const b = here.window();
      const saved = a.store.keepDraft(DRAFT);
      if (!saved.ok) throw new Error(saved.line);
      b.deliver();
      b.store.chooseTheme("ocean");
      a.deliver();
      expect(b.store.picks()).toHaveLength(1);
      if (action === "edits") a.store.saveTheme({ ...saved.theme, name: "Dawn" }, "gallery");
      else a.store.deleteTheme(saved.theme.id);
      b.deliver();
      expect(b.store.shownTheme().id).toBe("ocean");
      expect(b.store.picks()).toEqual([]);
    });

  it("expires the chat reversal when another window chooses a theme, even before the storage event", async () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const { session } = await designed(a.store, "midnight", DRAFT);
    for (const sync of [false, true]) {
      localThemeReply("reset", a.store, session);
      const reversal = localThemeReply("undo", a.store, session)!.undo!;
      b.deliver();
      b.store.chooseBubbles("neutral");
      a.deliver();
      expect(reversal.available()).toBe(true);
      const id = sync ? "ember" : "ocean";
      b.store.chooseTheme(id);
      if (sync) a.sync();
      else {
        a.deliver();
        expect(reversal.available()).toBe(false);
      }
      reversal.run();
      expect(a.store.shownTheme().id).toBe(id);
      expect(reversal.available()).toBe(false);
    }
  });

  it("drops the designer's Undo in one window for a theme the other window changed or deleted", async () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const inB = await designed(b.store, "midnight", DRAFT);
    a.deliver();
    const harbour = b.store.shownTheme();
    expect(undoable(inB.session.get())).toHaveLength(1);
    // A renames it: B's Undo would take away A's change with the theme.
    a.store.saveTheme({ ...a.store.shownTheme(), name: "Harbour night" });
    b.deliver();
    expect(undoable(inB.session.get())).toEqual([]);
    inB.session.undo();
    expect(b.store.get().saved.map((theme) => theme.name)).toEqual(["Harbour night"]);
    a.deliver();
    expect(a.store.get().saved.map((theme) => theme.id)).toEqual([harbour.id]);

    // A theme the other window never touched keeps its Undo.
    const second = await designed(b.store, "dawn", { ...DRAFT, name: "Dawn" }, true);
    a.deliver();
    a.store.chooseBubbles("neutral");
    b.deliver();
    expect(undoable(second.session.get())).toHaveLength(1);
    // Deleted there: gone here too.
    a.store.deleteTheme(b.store.shownTheme().id);
    b.deliver();
    expect(undoable(second.session.get())).toEqual([]);
  });

  it("says the selection changed for a refinement whose theme the other window deleted", async () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    const host = storeHost(b.store);
    session.type("midnight");
    const first = session.ask(host, CHOICE);
    answer({ answer: DRAFT } as AgentAskEnd);
    await first;
    a.deliver();
    session.type("warmer");
    const refining = session.ask(host, CHOICE);
    a.store.deleteTheme(a.store.shownTheme().id);
    b.deliver();
    answer({ answer: { ...DRAFT, name: "Warm" } } as AgentAskEnd);
    expect(await refining).toEqual({ saved: "Warm", turn: 2 });
    // The deleted theme stays gone. Only the new result is kept, without switching.
    expect(b.store.get().saved.map((theme) => theme.name)).toEqual(["Warm"]);
    expect(b.dataset.palette).toBe("clawtrate");
    expect(session.get()).toMatchObject({
      asking: false,
      note: SELECTION_CHANGED,
      question: "",
    });
  });

  it("never tells the other window of a change storage didn't keep", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("ocean");
    b.deliver();
    // The choice is written, then the paint isn't: storage is put back, and no stamp is written.
    here.fail((key) => (key === "paint" ? "throw" : undefined));
    expect(a.store.chooseTheme("ember")).toBe(false);
    here.fail(null);
    expect(a.dataset.palette).toBe("ember");
    b.deliver();
    expect(b.dataset.palette).toBe("ocean");
    expect(b.changes()).toBe(1);
  });

  it("keeps a window's changes that weren't kept when the other window saves, and overwrites nothing of that", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    here.fail(() => "throw");
    const made = b.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    here.fail(null);
    // Storage still refuses this window's writes; the other window picks a theme, and it is saved.
    b.fail(() => "throw");
    a.store.chooseTheme("ember");
    b.deliver();
    // Its saved pick shows here, and the theme made here is still here, for this session.
    expect(b.store.get()).toMatchObject({ light: "ember", dark: "ember" });
    expect(b.store.get().saved).toEqual([made.theme]);
    expect(b.store.unkept()).toBe(true);
    // The next change kept here keeps both: the other window's pick is not undone.
    b.fail(null);
    expect(b.store.chooseBubbles("neutral")).toBe(true);
    a.deliver();
    expect(a.store.get()).toMatchObject({ light: "ember", dark: "ember", bubbles: "neutral" });
    expect(a.store.get().saved).toEqual([made.theme]);
  });

  it("keeps this window's theme beside the saved one, as a copy, when both windows changed it", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const first = a.store.keepDraft(DRAFT);
    if (!first.ok) throw new Error(first.line);
    b.deliver();
    here.fail(() => "throw");
    b.store.saveTheme({
      ...b.store.shownTheme(),
      dark: { ...b.store.shownTheme().dark, sidebar: "#3a2010" },
    });
    here.fail(null);
    a.store.saveTheme({ ...a.store.shownTheme(), name: "Harbour night" });
    b.deliver();
    // This window's is a copy, named as Duplicate names one.
    const names = b.store.get().saved.map((theme) => theme.name);
    expect(names).toEqual(["Harbour copy", "Harbour night"]);
    // The saved one is the other window's; this window's, under a new id, stays in use here.
    const mine = b.store.get().saved[0]!;
    expect(mine.id).not.toBe(first.theme.id);
    expect(mine.dark.sidebar).toBe("#3a2010");
    expect(b.store.shownTheme().id).toBe(mine.id);
    expect(b.store.get().saved[1]).toEqual(a.store.get().saved[0]);
    // Kept with the next change here: both, and the other window's change as it made it.
    b.store.chooseBubbles("neutral");
    a.deliver();
    expect(a.store.get().saved.map((theme) => theme.name)).toEqual([
      "Harbour copy",
      "Harbour night",
    ]);
    expect(a.store.get().saved.find((theme) => theme.id === first.theme.id)?.name).toBe(
      "Harbour night",
    );
  });

  it("keeps this window's theme as it is when the other window changed something else", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const first = a.store.keepDraft(DRAFT);
    if (!first.ok) throw new Error(first.line);
    b.deliver();
    here.fail(() => "throw");
    b.store.saveTheme({ ...b.store.shownTheme(), name: "Harbour mine" });
    here.fail(null);
    b.fail(() => "throw");
    a.store.chooseBubbles("neutral");
    b.deliver();
    expect(b.store.get().saved.map((theme) => theme.name)).toEqual(["Harbour mine"]);
    expect(b.store.get()).toMatchObject({ bubbles: "neutral", light: first.theme.id });
    expect(b.store.unkept()).toBe(true);
  });
});

describe("F-786: two windows saving before either has heard the other", () => {
  /** Delivers every window's held writes, round after round, until none is left. */
  const settle = (...windows: Array<{ deliver(): void }>) => {
    for (let round = 0; round < 6; round += 1) for (const each of windows) each.deliver();
  };
  const names = (store: AppearanceStore) =>
    store
      .get()
      .saved.map((theme) => theme.name)
      .sort();

  it("keeps a theme made in one window when the other saves a theme of its own without having heard", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const made = a.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    // B hasn't heard of Harbour, and its save writes a list without it.
    expect(b.store.keepDraft({ ...DRAFT, name: "Dawn" }).ok).toBe(true);
    expect(names(openedStore(here.storage))).toEqual(["Dawn"]);
    a.deliver();
    // Still in A's window, and written again.
    expect(names(a.store)).toEqual(["Dawn", "Harbour"]);
    expect(names(openedStore(here.storage))).toEqual(["Dawn", "Harbour"]);
    b.deliver();
    expect(names(b.store)).toEqual(["Dawn", "Harbour"]);
    expect(b.store.get().saved.find((theme) => theme.id === made.theme.id)).toEqual(made.theme);
    expect(a.store.unkept()).toBe(false);
  });

  it("keeps a refinement made in one window when the other saves without having heard", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const first = a.store.keepDraft(DRAFT);
    if (!first.ok) throw new Error(first.line);
    b.deliver();
    const refined = a.store.saveTheme({
      ...a.store.shownTheme(),
      dark: { ...a.store.shownTheme().dark, sidebar: "#3a2010" },
    });
    if ("refused" in refined) throw new Error(refined.refused);
    expect(b.store.keepDraft({ ...DRAFT, name: "Dawn" }).ok).toBe(true);
    settle(a, b);
    for (const store of [a.store, b.store, openedStore(here.storage)]) {
      // The refinement, under its own id: no copy, nothing lost.
      expect(names(store)).toEqual(["Dawn", "Harbour"]);
      expect(store.get().saved.find((theme) => theme.id === first.theme.id)?.dark.sidebar).toBe(
        refined.theme.dark.sidebar,
      );
    }
  });

  it("never brings back a theme the other window deleted that this window had seen", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const first = a.store.keepDraft(DRAFT);
    if (!first.ok) throw new Error(first.line);
    b.deliver();
    // B deletes it, and A, not having heard, changes something else; A's write lands last.
    b.store.deleteTheme(first.theme.id);
    a.store.chooseBubbles("neutral");
    settle(a, b);
    expect(a.store.get().saved).toEqual([]);
    expect(b.store.get().saved).toEqual([]);
    expect(opened(here.storage)).toMatchObject({ saved: [], bubbles: "neutral" });
    // A's next change doesn't write it back either.
    a.store.chooseTheme("ember");
    settle(a, b);
    expect(opened(here.storage).saved).toEqual([]);
    expect(b.store.get()).toMatchObject({ saved: [], light: "ember" });
  });

  it("keeps every window's theme when three save before any has heard", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const c = here.window();
    a.store.keepDraft({ ...DRAFT, name: "Harbour" });
    b.store.keepDraft({ ...DRAFT, name: "Dawn" });
    c.store.keepDraft({ ...DRAFT, name: "Ember glow" });
    settle(a, b, c);
    const all = ["Dawn", "Ember glow", "Harbour"];
    for (const store of [a.store, b.store, c.store]) expect(names(store)).toEqual(all);
    expect(names(openedStore(here.storage))).toEqual(all);
    // The same stamp heard again, or late, changes nothing.
    const seen = [a, b, c].map((each) => each.changes());
    for (const each of [a, b, c]) {
      each.hear(STAMP);
      each.hear(STAMP);
    }
    expect([a, b, c].map((each) => each.changes())).toEqual(seen);
  });

  it("takes in a newer change it finds in storage before it saves, though its event hasn't come", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    const made = a.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    // B can read A's write, but hasn't heard its event yet.
    b.sync();
    expect(b.store.keepDraft({ ...DRAFT, name: "Dawn" }).ok).toBe(true);
    expect(names(b.store)).toEqual(["Dawn", "Harbour"]);
    expect(names(openedStore(here.storage))).toEqual(["Dawn", "Harbour"]);
    // Its event, when it comes, is one B has taken in: nothing more changes.
    const seen = b.changes();
    b.deliver();
    expect(b.changes()).toBe(seen);
    a.deliver();
    expect(names(a.store)).toEqual(["Dawn", "Harbour"]);
  });

  it("paints what the other window saved when a picture size is chosen again to retry its save", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    here.fail(() => "throw");
    expect(a.store.chooseSidebarPictures("large")).toBe(false);
    here.fail(null);
    expect(b.store.chooseTheme("ocean")).toBe(true);
    // A can read B's write, but hasn't heard its event yet.
    a.sync();
    expect(a.store.chooseSidebarPictures("large")).toBe(true);
    expect(a.dataset.palette).toBe("ocean");
    expect(a.dataset.sidebarPictures).toBe("large");
  });
});

describe("F-786: Delete, then Undo", () => {
  /** A theme saved and in use, with System chosen, in a window whose address sets the mode. */
  function deletedThenUndone(search: string) {
    const here = device();
    const page = here.window(search);
    const made = page.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    page.store.chooseMode("system");
    const undo = page.store.deleteTheme(made.theme.id)!;
    expect(undo.kept).toBe(true);
    return { here, page, theme: made.theme, undo };
  }

  for (const [where, search] of [
    ["", ""],
    [", in a window whose address sets the mode", "?theme=dark"],
  ] as const)
    it(`brings the theme back kept, marked, counted and in storage${where}`, () => {
      const { here, page, theme, undo } = deletedThenUndone(search);
      expect(page.store.restoreTheme(undo)).toBe(true);
      expect(page.store.get().saved).toEqual([theme]);
      expect(page.store.keeps(theme.id)).toBe(true);
      expect(page.store.unkept()).toBe(false);
      // In storage: a restart has it.
      expect(opened(here.storage).saved).toEqual([theme]);
      expect(createAppearanceStore(openedHost(here.storage, search)).get().saved).toEqual([theme]);
    });

  it("#7239: Undo gives a theme its own name when another window took the old one", () => {
    const { here, page, theme, undo } = deletedThenUndone("");
    const other = here.window();
    const made = other.store.keepDraft({ ...DRAFT, name: "harbour", dark: LIGHT_SIX });
    if (!made.ok) throw new Error(made.line);

    // The new save is in storage, but its event hasn't reached the window offering Undo.
    page.sync();
    expect(page.store.restoreTheme(undo)).toBe(true);
    other.deliver();
    const restored = { ...theme, name: "Harbour 2" };
    for (const store of [page.store, other.store, openedStore(here.storage)]) {
      expect(store.get().saved).toEqual([restored, made.theme]);
      expect(store.shownTheme().id).toBe(made.theme.id);
    }

    const session = createDesignerSession(heldBridge().bridge);
    localThemeReply("Harbour 2", page.store, session);
    expect(page.store.shownTheme().id).toBe(theme.id);
    localThemeReply("Harbour", page.store, session);
    expect(page.store.shownTheme().id).toBe(made.theme.id);
  });

  it("brings it back in a second window open beside it", () => {
    const here = device();
    const a = here.window("?theme=dark");
    const b = here.window("?theme=dark");
    const made = a.store.keepDraft(DRAFT);
    if (!made.ok) throw new Error(made.line);
    a.store.chooseMode("system");
    b.deliver();
    const undo = a.store.deleteTheme(made.theme.id)!;
    b.deliver();
    expect(b.store.get().saved).toEqual([]);
    expect(a.store.restoreTheme(undo)).toBe(true);
    b.deliver();
    for (const store of [a.store, b.store]) {
      expect(store.get().saved).toEqual([made.theme]);
      expect(store.keeps(made.theme.id)).toBe(true);
    }
    expect(opened(here.storage).saved).toEqual([made.theme]);
  });

  it("brings it back for this session when storage refuses the Undo: not marked, and said", () => {
    const { here, page, theme, undo } = deletedThenUndone("?theme=dark");
    here.fail(() => "throw");
    // False: the gallery says changes last for this session.
    expect(page.store.restoreTheme(undo)).toBe(false);
    expect(page.store.get().saved).toEqual([theme]);
    expect(page.store.keeps(theme.id)).toBe(false);
    expect(page.store.unkept()).toBe(true);
    expect(opened(here.storage).saved).toEqual([]);
  });
});

describe("#3218: one change for a theme and its settings", () => {
  it("follows a scene-only edit once in a second window and leaves the paint unchanged", () => {
    const { here, page, harbour } = withHarbour();
    const other = here.window();
    const painted = new Map(other.style);
    page.store.saveTheme({ ...harbour, scene: "cape" });
    other.deliver();
    expect(other.store.shownTheme()).toMatchObject({ id: harbour.id, scene: "cape" });
    expect(other.style).toEqual(painted);
    other.deliver();
    expect(other.changes()).toBe(1);
  });

  it("rolls the list back if the settings copy fails, and retries on the next change", () => {
    const { here, page, harbour } = withHarbour();
    const other = here.window();
    const before = new Map(here.storage);
    here.fail((key) => (key === "theme-settings" ? "throw" : undefined));
    const result = page.store.saveTheme({ ...harbour, scene: "isle" });
    expect(result).toMatchObject({ kept: false });
    expect(page.store.shownTheme().scene).toBe("isle");
    expect(here.storage).toEqual(before);
    other.deliver();
    expect(other.store.shownTheme()).not.toHaveProperty("scene");
    here.fail(null);
    page.store.chooseMode("light");
    other.deliver();
    expect(other.store.shownTheme().scene).toBe("isle");
  });
});

describe("the saved theme limit", () => {
  const sky = (n: number) =>
    JSON.stringify({
      version: 1,
      name: `Sky ${n}`,
      colors: { accent: "#abc" },
      scene: "aurora",
    });
  const line = (name: string) =>
    `Couldn't save ${name}: you already have 200 themes, the most Clawtrate keeps. Delete one, then try again.`;

  // Make the full list once through Import. Every test opens its own copy.
  function filled() {
    const here = device();
    const { store } = here.window();
    for (let n = 1; n <= 200; n += 1)
      expect(store.importTheme(sky(n))).toMatchObject({ ok: true, kept: true });
    return Object.fromEntries(here.storage);
  }
  let seed: Record<string, string>;
  const full = () => device((seed ??= filled()));
  function checkBoth(storage: Map<string, string>, store: AppearanceStore) {
    const { saved } = store.get();
    expect(opened(storage).saved).toEqual(saved);
    expect(JSON.parse(storage.get("saved-themes")!).map(({ id }: { id: string }) => id)).toEqual(
      saved.map(({ id }) => id),
    );
    expect(JSON.parse(storage.get("theme-settings")!)).toEqual(
      saved
        .filter((theme) => theme.scene)
        .map(({ id, scene, art, look, layout, seed }) => ({ id, scene, art, look, layout, seed })),
    );
  }

  it("refuses an Adjust copy at capacity and leaves all settings and the selection intact", () => {
    const here = full();
    const { store } = here.window();
    store.chooseTheme("iris");
    const before = new Map(here.storage);
    expect(store.adjustTheme({ ...DEFAULT_LOOK, shape: "soft" }, store.themeRevision())).toEqual({
      refused: line("Iris copy"),
    });
    expect(here.storage).toEqual(before);
    expect(store.shownTheme().id).toBe("iris");
    checkBoth(here.storage, store);
  });

  it("refuses import 201 and keeps every accepted theme and its settings", () => {
    const here = full();
    const { store } = here.window();
    const before = new Map(here.storage);
    expect(store.importTheme(sky(201))).toEqual({ ok: false, full: true, line: line("Sky 201") });
    expect(store.get().saved.map((theme) => theme.name)).toEqual(
      Array.from({ length: 200 }, (_, i) => `Sky ${200 - i}`),
    );
    expect(store.shownTheme().name).toBe("Sky 200");
    expect(here.storage).toEqual(before);
    checkBoth(here.storage, store);
  });

  it("keeps all 200 through a refused save, restart and mode change", () => {
    const here = full();
    const { store } = here.window();
    const accepted = store.get().saved;
    store.importTheme(sky(201));
    const again = here.window().store;
    again.chooseMode("light");
    expect(again.get().saved).toEqual(accepted);
    checkBoth(here.storage, again);
  });

  it("preserves even the oldest theme a previous build accepted above the limit", () => {
    const here = full();
    const records = JSON.parse(here.storage.get("saved-themes")!);
    const settings = JSON.parse(here.storage.get("theme-settings")!);
    const id = "custom-ffffffffffffffff";
    // A scene on the record still wins when the backup disagrees. A missing one recovers.
    records[0].scene = "isle";
    records.push({ ...records[0], id, name: "Oldest", scene: undefined });
    settings.push({ id, scene: "cape" });
    here.storage.set("saved-themes", JSON.stringify(records));
    here.storage.set("theme-settings", JSON.stringify(settings));
    const { store } = here.window();
    store.chooseMode("light");
    expect(store.get().saved[0]?.scene).toBe("isle");
    expect(store.get().saved.at(-1)).toMatchObject({ id, name: "Oldest", scene: "cape" });
    expect(store.importTheme(sky(202)).ok).toBe(false);
    checkBoth(here.storage, store);
    store.deleteTheme(id);
    expect(here.storage.get("theme-settings")).not.toContain(id);
    checkBoth(here.storage, store);
  });

  it("permits an edit at capacity, then only one replacement after a deletion", () => {
    const here = full();
    const { store } = here.window();
    const first = store.shownTheme();
    expect(store.saveTheme({ ...first, scene: "isle" })).toMatchObject({ kept: true });
    checkBoth(here.storage, store);
    store.deleteTheme(first.id);
    expect(store.importTheme(sky(201))).toMatchObject({ ok: true, kept: true });
    expect(store.saveTheme({ ...first, id: "", name: "Morning" })).toEqual({
      refused: line("Morning"),
    });
    expect(store.get().saved).toHaveLength(200);
    checkBoth(here.storage, store);
  });

  it("refuses Duplicate without changing the selection or either list", () => {
    const here = full();
    const { store } = here.window();
    const before = new Map(here.storage);
    expect(store.duplicateTheme(store.shownTheme().id)).toEqual({ refused: line("Sky 200 copy") });
    expect(here.storage).toEqual(before);
    expect(store.shownTheme().name).toBe("Sky 200");
    checkBoth(here.storage, store);
  });

  it("keeps a blocked Undo available until a place opens, even before another window's event", () => {
    const here = full();
    const page = here.window();
    const undo = page.store.deleteTheme(page.store.shownTheme().id)!;
    const other = here.window();
    expect(other.store.importTheme(sky(201)).ok).toBe(true);
    page.sync();
    const before = new Map(here.storage);
    expect(page.store.restoreTheme(undo)).toEqual({
      refused:
        "Couldn't bring back Sky 200: you already have 200 themes, the most Clawtrate keeps. Delete one, then try again.",
    });
    expect(here.storage).toEqual(before);
    checkBoth(here.storage, page.store);
    page.store.deleteTheme(page.store.shownTheme().id);
    expect(page.store.restoreTheme(undo)).toBe(true);
    expect(page.store.get().saved[0]).toEqual(undo.theme);
    checkBoth(here.storage, page.store);
  });

  it("checks the last place against a save another window has already written", () => {
    const here = full();
    const page = here.window();
    page.store.deleteTheme(page.store.shownTheme().id);
    const other = here.window();
    other.store.importTheme(sky(201));
    page.sync();
    expect(page.store.importTheme(sky(202))).toEqual({
      ok: false,
      full: true,
      line: line("Sky 202"),
    });
    expect(page.store.shownTheme().name).toBe("Sky 201");
    checkBoth(here.storage, page.store);
  });

  it("retries a full gallery save without applying the answer over a newer choice", async () => {
    const { store } = full().window();
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    const host = storeHost(store);
    session.startNew(host);
    session.type("a copper accent");
    const pending = session.ask(host, CHOICE);
    store.chooseTheme("ocean");
    answer({ answer: DRAFT });
    expect(await pending).toEqual({ failure: line("Harbour") });
    store.deleteTheme(store.get().saved.at(-1)!.id);
    const result = await session.ask(host, CHOICE);
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
    expect(store.shownTheme().id).toBe("ocean");
    expect(store.get().saved[0]?.name).toBe("Harbour");
    expect(result).toHaveProperty("saved");
  });

  for (const fresh of [true, false])
    it(`leaves the refused ${fresh ? "New" : "Refine"} draft open and saves that answer on retry`, async () => {
      const here = full();
      const { store } = here.window();
      const { bridge, answer } = heldBridge();
      const session = createDesignerSession(bridge);
      const host = storeHost(store);
      if (fresh) session.startNew(host);
      else {
        // After one design, choosing a built-in makes Refine save a copy.
        store.deleteTheme(store.shownTheme().id);
        session.type("some blue");
        const first = session.ask(host, CHOICE);
        answer({ answer: DRAFT });
        await first;
        store.chooseTheme("ocean");
      }
      const name = fresh ? "Harbour" : "Ocean copy";
      const before = new Map(here.storage);
      session.type("a copper accent");
      const asking = session.ask(host, CHOICE);
      answer({ answer: DRAFT });
      expect(await asking).toEqual({ failure: line(name) });
      expect(session.get()).toMatchObject({
        asking: false,
        fresh,
        question: "a copper accent",
        failure: line(name),
      });
      expect(here.storage).toEqual(before);
      checkBoth(here.storage, store);
      store.deleteTheme(store.get().saved.at(-1)!.id);
      const retry = session.ask(host, CHOICE);
      expect(bridge.invoke).toHaveBeenCalledTimes(fresh ? 1 : 2);
      expect(await retry).toMatchObject({ kept: { name } });
      expect(store.shownTheme()).toMatchObject({ name, designed: true });
      checkBoth(here.storage, store);
    });
});

describe("Extended theme on this device", () => {
  it("follows another window's theme default until someone chooses a switch position", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseTheme("iris");
    b.deliver();
    expect(b.store.get().extended).toBe(true);
    b.store.chooseTheme("clawtrate");
    a.deliver();
    expect(a.store.get().extended).toBe(false);
    expect(here.storage.has("extended")).toBe(false);

    a.store.chooseExtended(true);
    b.deliver();
    expect(b.store.get().extended).toBe(true);
    b.store.chooseTheme("iris");
    b.store.chooseExtended(false);
    a.deliver();
    expect(a.store.get().extended).toBe(false);
    a.store.chooseTheme("clawtrate");
    a.store.chooseTheme("ocean");
    expect(here.window().store.get().extended).toBe(false);
  });

  it("keeps a concurrent switch choice when another window changes the theme", () => {
    const here = device();
    const a = here.window();
    const b = here.window();
    a.store.chooseExtended(true);
    b.store.chooseTheme("ocean");
    a.deliver();
    b.deliver();
    expect(here.storage.get("extended")).toBe("on");
    expect(a.store.shownTheme().id).toBe("ocean");
    b.store.chooseTheme("clawtrate");
    a.deliver();
    expect(a.store.get().extended).toBe(true);
    expect(here.window().store.get().extended).toBe(true);
  });

  // A colors-only saved theme now starts in Colors only (#3557, below); one with a picture starts on.
  it("starts on for a saved theme with a picture, follows other windows and can be undone independently of a gallery pick", () => {
    const { here, page, harbour } = withPictured();
    const other = here.window();
    const host = storeHost(page.store);
    expect(host.extended?.()).toBe(true);
    page.store.chooseTheme("ocean");
    host.chooseExtended?.(false);
    expect(host.undoes?.()).toBe("colors only");
    expect(here.window().store.get().extended).toBe(false);
    other.deliver();
    expect(other.store.get().extended).toBe(false);
    host.undoPick?.();
    expect(host.extended?.()).toBe(true);
    expect(host.undoes?.()).toBe("theme switch");
    host.undoPick?.();
    expect(page.store.shownTheme()).toEqual(harbour);
    other.deliver();
    expect(other.store.get().extended).toBe(true);
    other.store.chooseExtended(false);
    page.deliver();
    expect(host.picks?.()).toEqual([]);
    host.chooseExtended?.(true);
    expect(host.undoes?.()).toBe("extended style");
    host.undoPick?.();
    expect(page.store.get().extended).toBe(false);
  });
  it("reports a session-only switch and retries it on the next save", () => {
    const here = device();
    const { store } = here.window();
    store.chooseTheme("iris");
    here.fail((key) => (key === "extended" ? "throw" : undefined));
    expect(store.chooseExtended(false)).toEqual({ line: SESSION_LINE });
    expect(store.get().extended).toBe(false);
    expect(here.window().store.get().extended).toBe(true);
    here.fail(null);
    store.chooseMode("light");
    expect(here.window().store.get().extended).toBe(false);
  });
});

it("keeps a refused wallpaper draft and retries the same answer in Colors only", async () => {
  const { store, host } = device().window();
  const line =
    "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.";
  host.checkScene = () => line;
  const studio = storeHost(store);
  const { bridge, answer } = heldBridge();
  const session = createDesignerSession(bridge);
  const words = "a calm harbour";
  session.type(words);
  const pending = session.ask(studio, CHOICE);
  answer({ answer: DRAFT } as AgentAskEnd);
  expect(await pending).toEqual({ failure: line });
  expect(session.get()).toMatchObject({ failure: line, question: words, asking: false });
  expect(store.get().saved).toEqual([]);
  expect(store.shownTheme().name).toBe("Clawtrate");
  studio.chooseExtended?.(false);
  const retry = session.ask(studio, CHOICE);
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  expect(await retry).toMatchObject({ kept: { name: "Harbour" } });
  expect(store.get().saved).toHaveLength(1);
});

describe("a Studio design after leaving Appearance", () => {
  function start() {
    const here = device();
    const page = here.window();
    const held = heldBridge();
    const session = designerSession(held.bridge);
    const host = storeHost(page.store);
    const leave = session.showStudio();
    session.type("warm lights");
    const job = session.ask(host, CHOICE);
    leave();
    return { ...held, here, page, session, host, job };
  }

  it("keeps the window's question, saves its answer and lets the notice undo just its turn", async () => {
    const { page, here, bridge, answer, session, job } = start();
    expect(designerSession(bridge).get().asking).toBe(true);
    answer({ answer: DRAFT });
    await job;
    const theme = page.store.shownTheme();
    expect(openedStore(here.storage).shownTheme().id).toBe(theme.id);
    expect(session.get().turns).toMatchObject([
      { target: theme.id, name: "Harbour", text: "warm lights" },
    ]);
    expect(session.notice()).toMatchObject({
      text: "Studio finished “Harbour”.",
      target: theme.id,
    });
    expect(session.notice()?.undo).toBeDefined();
    session.notice()?.undo?.();
    expect(page.store.shownTheme().id).toBe("clawtrate");
    expect(page.store.get().saved).toEqual([]);
    expect(session.get().turns).toEqual([]);
    expect(session.notice()).toBeNull();
  });

  it("checks a separate Studio design in light and dark before adding it to the gallery", async () => {
    const { here, page, answer, job, session } = start();
    page.store.chooseTheme("ocean");
    const before = new Map(here.storage);
    const picks = page.store.picks();
    const checked: string[] = [];
    page.host.checkScene = (theme, mode) => {
      checked.push(theme.name + " " + mode);
      return mode === "dark" ? "The drawing was refused." : undefined;
    };
    answer({ answer: DRAFT });
    expect(await job).toEqual({ failure: "The drawing was refused." });
    expect(checked).toEqual(["Harbour light", "Harbour dark"]);
    expect(session.get().question).toBe("warm lights");
    expect(page.store.shownTheme().id).toBe("ocean");
    expect(page.store.picks()).toEqual(picks);
    expect(here.storage).toEqual(before);
  });

  it("stores the answer beside another window's newer save even before the storage event", async () => {
    const { here, page, answer, session, job } = start();
    const other = here.window();
    other.store.keepDraft({ ...DRAFT, name: "Dawn" });
    page.sync();
    answer({ answer: DRAFT });
    await job;
    other.deliver();
    const id = page.store.get().saved[0]!.id;
    expect(other.store.shownTheme().name).toBe("Dawn");
    expect(openedStore(here.storage).shownTheme().name).toBe("Dawn");
    expect(other.store.get().saved.map((theme) => theme.name)).toEqual(["Harbour", "Dawn"]);
    expect(session.get().turns).toMatchObject([{ target: id, name: "Harbour" }]);
    expect(session.notice()?.target).toBe(id);
    expect(session.notice()?.undo).toBeUndefined();
    expect(session.get().kept).toEqual([]);
  });

  it("keeps another window's mode Undo when only a separate design arrives", async () => {
    const { here, page, answer, job } = start();
    const other = here.window();
    const previous = other.store.get().mode;
    const undo = localThemeReply(
      "light",
      other.store,
      createDesignerSession(heldBridge().bridge),
    )!.undo!;
    expect(undo.available()).toBe(true);
    page.sync();
    answer({ answer: DRAFT });
    await job;
    other.deliver();
    expect(other.store.get().mode).toBe("light");
    expect(undo.available()).toBe(true);
    undo.run();
    expect(other.store.get().mode).toBe(previous);
    expect(other.store.get().saved[0]?.name).toBe("Harbour");
  });

  it("keeps the editor's live colours when a separate design arrives", async () => {
    const { page, answer, job } = start();
    page.store.chooseTheme("ocean");
    const theme = page.store.shownTheme();
    page.store.previewTheme({ ...theme, dark: { ...theme.dark, accent: "#c09100" } }, "dark");
    const painted = new Map(page.style);
    expect(page.dataset.palette).toBe("preview");
    answer({ answer: DRAFT });
    await job;
    expect(page.store.get().saved[0]?.name).toBe("Harbour");
    expect(page.dataset.palette).toBe("preview");
    expect(page.style).toEqual(painted);
  });

  for (const aside of [false, true])
    it(`offers to export the ${aside ? "separate" : "applied"} design when storage fails`, async () => {
      const { here, page, answer, job, session } = start();
      if (aside) page.store.chooseTheme("ocean");
      here.fail((key) => (key === "saved-themes" ? "throw" : undefined));
      answer({ answer: DRAFT });
      await job;
      expect(openedStore(here.storage).get().saved).toEqual([]);
      expect(session.get().turns[0]?.reply).toBe("Created Harbour for this session.");
      expect(session.notice()).toMatchObject({
        target: page.store.get().saved[0]!.id,
        text: aside
          ? "Studio finished “Harbour” for this session. Open it to use or export it."
          : "Studio finished “Harbour” for this session. Export it to keep a copy.",
      });
      expect(!!session.notice()?.undo).toBe(!aside);
      expect(page.store.shownTheme().id).toBe(aside ? "ocean" : session.notice()?.target);
    });

  it("protects a choice made after a background refinement even from a stale Undo", async () => {
    const { page, answer, session, job, host } = start();
    answer({ answer: DRAFT });
    await job;
    session.type("darken the background");
    const next = session.ask(host, CHOICE);
    answer({ answer: { ...DRAFT, dark: { ...SIX, background: "#000000" } } });
    await next;
    const undo = session.notice()?.undo;
    expect(undo).toBeDefined();
    page.store.chooseTheme("ocean");
    undo?.();
    expect(page.store.shownTheme().id).toBe("ocean");
  });

  it("shows a failure away without sending the prompt to the rail or changing the theme", async () => {
    const { page, answer, session, job } = start();
    answer({ refused: "No answer." });
    await job;
    expect(session.notice()).toEqual({
      text: "Studio couldn't finish “New theme”. Your theme is unchanged.",
    });
    expect(session.get().question).toBe("warm lights");
    expect(session.get().failure).toBeTruthy();
    expect(page.store.get().saved).toEqual([]);
  });

  it("only Stop in the reopened Studio ends the held question and ignores a late answer", async () => {
    const { session, host, bridge, answer, page, job } = start();
    const again = designerSession(bridge);
    const leave = again.showStudio();
    again.startNew(host);
    again.refine(host);
    expect(again.get().asking).toBe(true);
    again.stop();
    leave();
    answer({ answer: DRAFT });
    expect(await job).toEqual({ stopped: true });
    expect(session.get().question).toBe("warm lights");
    expect(session.notice()).toBeNull();
    expect(page.store.get().saved).toEqual([]);
    expect(bridge.invoke).toHaveBeenCalledTimes(2);
  });

  it("says nothing in the rail when the person returns before the answer", async () => {
    const { session, answer, job } = start();
    const leave = session.showStudio();
    answer({ answer: DRAFT });
    await job;
    leave();
    expect(session.notice()).toBeNull();
    expect(session.get().turns[0]?.name).toBe("Harbour");
  });

  it("keeps the original previews, timer and Stop across remounts without sending twice", async () => {
    const page = device().window();
    const { bridge, answer } = heldBridge();
    const host = storeHost(page.store);
    const studio = designerSession(bridge);
    let now = 500;
    const progress = designerProgress(studio, () => now);
    const leave = studio.showStudio();
    const references = [{ preview: "local thumbnail", wire: "small preview" }];
    studio.attach(references);
    const job = studio.ask(host, { ...CHOICE, recipient: "Claude Code" });
    leave();
    now += 75000;
    const reopened = designerSession(bridge);
    const close = reopened.showStudio();
    expect(reopened.get()).toMatchObject({ references, asking: true, sendingTo: "Claude Code" });
    expect(designerProgress(reopened)).toBe(progress);
    expect(progress.now() - progress.get().since!).toBe(75000);
    expect(bridge.invoke).toHaveBeenCalledOnce();
    reopened.stop();
    close();
    answer({ answer: DRAFT });
    expect(await job).toEqual({ stopped: true });
    expect(studio.get().references).toEqual(references);
    expect(studio.notice()).toBeNull();
  });

  it("finishes for an unfocused window and preserves the original picture across a late choice", async () => {
    const page = device().window();
    const { bridge, answer } = heldBridge();
    const host = storeHost(page.store);
    const source = {
      ...page.store.shownTheme(),
      id: "",
      name: "Evening",
      designed: true as const,
      wallpaper: "a".repeat(64),
    };
    page.store.saveTheme(source);
    const studio = designerSession(bridge);
    const close = studio.showStudio(() => false);
    const checking = Promise.withResolvers<"quiet">();
    const check = vi.spyOn(host, "checkRefinement").mockReturnValue(checking.promise);
    studio.type("warm lights");
    const job = studio.ask(host, CHOICE);
    answer({ answer: DRAFT });
    await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
    page.store.chooseTheme("ocean");
    const picks = page.store.picks();
    checking.resolve("quiet");
    await job;
    close();
    expect(page.store.picks()).toEqual(picks);
    expect(page.store.shownTheme().id).toBe("ocean");
    expect(page.store.get().saved[0]).toMatchObject({
      wallpaper: source.wallpaper,
      wallpaperContrast: "quiet",
      name: "Harbour",
    });
    expect(studio.get().turns[0]).toMatchObject({ wallpaperKept: true, contrastChecked: true });
    expect(studio.notice()?.text).toBe("Studio finished “Harbour”.");
    expect(studio.notice()?.undo).toBeUndefined();
  });

  it("confirms a new theme once and gives return feedback only for a successful notice Undo", async () => {
    const page = device().window();
    const { bridge, answer } = heldBridge();
    const host = storeHost(page.store);
    const studio = designerSession(bridge);
    const progress = designerProgress(studio);
    const felt: string[] = [];
    const release = hapticsFrom((kind) => felt.push(kind));
    try {
      for (const stale of [false, true]) {
        studio.type("warm lights");
        const job = askFromCard(studio, progress, host, CHOICE);
        answer({ answer: DRAFT });
        await job;
        expect(felt.splice(0)).toEqual(["confirm"]);
        const undo = studio.notice()?.undo;
        expect(undo).toBeDefined();
        if (stale) page.store.chooseTheme("ocean");
        undo?.();
        undo?.();
        expect(felt.splice(0)).toEqual(stale ? [] : ["return"]);
      }
    } finally {
      release();
    }
  });
});

describe("a gallery theme's own light and weather", () => {
  const MARKS = ["sceneAlive", "sceneEffect", "sceneAura", "sceneMotion", "sceneFrame"] as const;
  const marks = (dataset: Record<string, string | undefined>) =>
    Object.fromEntries(MARKS.map((key) => [key, dataset[key]]));
  const none = Object.fromEntries(MARKS.map((key) => [key, undefined]));

  it("#3494: is marked for the side shown, at Gentle and with no layout, only while Extended is on", () => {
    const { store, dataset } = device().window();
    store.chooseExtended(true);
    for (const theme of THEMES)
      for (const mode of ["dark", "light"] as const) {
        store.chooseTheme(theme.id);
        store.chooseMode(mode);
        const alive = theme.alive?.[mode];
        expect(marks(dataset), `${theme.id} in ${mode}`).toEqual(
          alive
            ? {
                ...none,
                sceneAlive: "",
                sceneEffect: alive.effect,
                sceneAura: alive.aura,
                sceneMotion: "slow",
              }
            : none,
        );
      }
    store.chooseTheme("ocean");
    store.chooseMode("dark");
    expect(dataset.sceneAlive).toBe("");
    store.chooseMode("light");
    expect(dataset.sceneAlive).toBeUndefined();
    store.chooseMode("dark");
    store.chooseExtended(false);
    expect(marks(dataset)).toEqual(none);
  });

  it("#3494: gives way to a layout while Adjust tries one, and comes back on Cancel", () => {
    const { store, dataset } = device().window();
    store.chooseExtended(true);
    store.chooseTheme("ocean");
    const revision = store.themeRevision();
    store.previewLook(DEFAULT_LOOK, revision, { ...DEFAULT_LAYOUT, frame: "left" });
    expect(marks(dataset)).toEqual({
      ...none,
      sceneEffect: "none",
      sceneAura: "none",
      sceneMotion: "slow",
      sceneFrame: "left",
    });
    // A look alone keeps the theme's own snow.
    store.previewLook({ ...DEFAULT_LOOK, font: "mono" }, revision);
    expect(dataset.sceneAlive).toBe("");
    expect(dataset.sceneEffect).toBe("snow");
    store.previewLook(null);
    expect(marks(dataset)).toMatchObject({ sceneAlive: "", sceneEffect: "snow" });
  });

  for (const [id, own, other] of [
    ["ocean", { sceneEffect: "snow", sceneAura: "none" }, undefined],
    ["clawtrate", { sceneEffect: "none", sceneAura: "glints" }, { effect: "none", aura: "glints" }],
  ] as const)
    it(`#3501: stops ${id}'s own while Adjust tries None alone, frames nothing, and saves no layout`, () => {
      const here = device();
      const { store, dataset } = here.window();
      store.chooseExtended(true);
      store.chooseTheme(id);
      store.chooseMode("dark");
      const revision = store.themeRevision();
      // Its own stops at once, with nothing of a layout marked.
      store.previewLook(DEFAULT_LOOK, revision, undefined, null);
      expect(marks(dataset)).toEqual(none);
      // Chosen back, or Cancel: it moves again.
      store.previewLook(DEFAULT_LOOK, revision);
      expect(marks(dataset)).toEqual({ ...none, sceneAlive: "", sceneMotion: "slow", ...own });
      store.previewLook(DEFAULT_LOOK, revision, undefined, null);
      store.previewLook(null);
      expect(marks(dataset)).toEqual({ ...none, sceneAlive: "", sceneMotion: "slow", ...own });
      // Saved: a plain copy, still on this side, with the other side's own where it has one.
      store.previewLook(DEFAULT_LOOK, revision, undefined, null);
      expect(store.adjustTheme(DEFAULT_LOOK, revision, undefined, undefined, null)).toMatchObject({
        kept: true,
      });
      store.previewLook(null);
      const [record] = JSON.parse(here.storage.get("saved-themes")!) as Record<string, unknown>[];
      expect(Object.keys(record!).sort()).toEqual(
        [
          "dark",
          "id",
          "light",
          "look",
          "name",
          "scene",
          "seed",
          ...(other ? ["alive"] : []),
        ].sort(),
      );
      expect(record!.alive).toEqual(other && { light: other });
      expect(marks(dataset)).toEqual(none);
    });

  /** The saved themes' records, as storage holds them, newest first. */
  const records = (here: ReturnType<typeof device>) =>
    JSON.parse(here.storage.get("saved-themes")!) as Record<string, unknown>[];
  /** The page's marks for `alive` moving Gentle with no layout; none for a still side. */
  const moving = (alive: { effect: string; aura: string } | undefined) =>
    alive
      ? {
          ...none,
          sceneAlive: "",
          sceneEffect: alive.effect,
          sceneAura: alive.aura,
          sceneMotion: "slow",
        }
      : none;
  const snow = { effect: "snow", aura: "none" } as const;
  const glints = { effect: "none", aura: "glints" } as const;
  const look = { ...DEFAULT_LOOK, font: "mono" } as const;
  /** A device with Ocean's copy, saved by Adjust with a new typeface in dark and in use. */
  const oceanCopy = () => {
    const here = device();
    const page = here.window();
    page.store.chooseExtended(true);
    page.store.chooseTheme("ocean");
    page.store.chooseMode("dark");
    const kept = page.store.adjustTheme(look, page.store.themeRevision());
    if ("refused" in kept) throw new Error(kept.refused);
    return { here, page, copy: kept.theme };
  };

  for (const [id, scene, alive] of [
    ["ocean", "alpine", { dark: snow }],
    ["lagoon", "isle", { light: glints, dark: glints }],
    ["clawtrate", "harbor", { light: glints, dark: glints }],
  ] as const)
    it(`#3519: a copy of ${id} saved by Adjust keeps its light or weather per side over its scene, and moves`, () => {
      const here = device();
      const { store, dataset } = here.window();
      store.chooseExtended(true);
      store.chooseTheme(id);
      // Saved from the side with nothing moving, where there is one: the copy keeps both sides.
      store.chooseMode("light");
      expect(store.adjustTheme(look, store.themeRevision())).toMatchObject({ kept: true });
      const [record] = records(here);
      expect(Object.keys(record!).sort()).toEqual([
        "alive",
        "dark",
        "id",
        "light",
        "look",
        "name",
        "scene",
        "seed",
      ]);
      expect(record).toMatchObject({ scene, alive });
      expect(store.shownTheme()).toMatchObject({ saved: true, scene, alive });
      for (const mode of ["dark", "light"] as const) {
        store.chooseMode(mode);
        expect(marks(dataset), mode).toEqual(moving(alive[mode as keyof typeof alive]));
      }
      // Colors only stops it without changing what is stored.
      const written = here.storage.get("saved-themes");
      store.chooseExtended(false);
      expect(marks(dataset)).toEqual(none);
      store.chooseExtended(true);
      expect(here.storage.get("saved-themes")).toBe(written);
    });

  it("#3494: a copy saved before keeps reading and writing as it was, and stays still", () => {
    const { here } = oceanCopy();
    // As a copy was kept before: no light or weather in the record or its backup.
    const [{ alive: _alive, ...before }] = records(here) as [Record<string, unknown>];
    const { alive: _kept, ...backup } = (
      JSON.parse(here.storage.get("theme-settings")!) as Record<string, unknown>[]
    )[0]!;
    here.storage.set("saved-themes", JSON.stringify([before]));
    here.storage.set("theme-settings", JSON.stringify([backup]));
    const written = here.storage.get("saved-themes");
    const { store, dataset } = here.window();
    expect(store.shownTheme()).toMatchObject({ id: before.id, scene: "alpine" });
    expect(store.shownTheme()).not.toHaveProperty("alive");
    for (const mode of ["dark", "light"] as const) {
      store.chooseMode(mode);
      expect(marks(dataset), mode).toEqual(none);
    }
    store.chooseExtended(false);
    store.chooseExtended(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    // Renamed, and Adjusted again with only a typeface: still nothing of its own.
    store.saveTheme({ ...store.shownTheme(), name: "Peaks" });
    store.chooseMode("dark");
    store.adjustTheme({ ...look, font: "sans" }, store.themeRevision());
    expect(records(here)[0]).not.toHaveProperty("alive");
    expect(marks(dataset)).toEqual(none);
  });

  it("#3519: Duplicate keeps it beside a drawn scene: Downtown's rain, a copy's snow, and Ocean's with its scene", () => {
    const { here, page, copy } = oceanCopy();
    const { store, dataset } = page;
    expect(store.duplicateTheme("ocean")).toMatchObject({ name: "Ocean copy 2" });
    expect(records(here)[0]).toMatchObject({ scene: "alpine", alive: { dark: snow } });
    expect(marks(dataset)).toEqual(moving(snow));
    expect(store.duplicateTheme("downtown")).toMatchObject({ name: "Downtown copy" });
    expect(records(here)[0]).toMatchObject({ scene: "city", alive: { dark: { effect: "rain" } } });
    expect(marks(dataset)).toEqual(moving({ effect: "rain", aura: "none" }));
    expect(store.duplicateTheme(copy.id)).toMatchObject({ name: "Ocean copy copy" });
    expect(records(here)[0]).toMatchObject({ scene: "alpine", alive: { dark: snow } });
    expect(marks(dataset)).toEqual(moving(snow));
  });

  it("#3519: Adjust keeps a copy's own through a typeface, and a layout or None alone drops it; Undo puts it back", () => {
    const { here, page, copy } = oceanCopy();
    const { store, dataset } = page;
    // Saved again with only a typeface: kept.
    expect(store.adjustTheme(DEFAULT_LOOK, store.themeRevision())).toMatchObject({ kept: true });
    expect(records(here)[0]).toMatchObject({ id: copy.id, alive: { dark: snow } });
    expect(marks(dataset)).toEqual(moving(snow));
    // A framing: the layout's own snow, and nothing else stored.
    const layout = { ...DEFAULT_LAYOUT, frame: "left", ...snow } as const;
    expect(store.adjustTheme(look, store.themeRevision(), undefined, layout)).toMatchObject({
      kept: true,
    });
    expect(records(here)[0]).toMatchObject({ id: copy.id, layout });
    expect(records(here)[0]).not.toHaveProperty("alive");
    expect(marks(dataset)).toMatchObject({ sceneAlive: undefined, sceneFrame: "left" });
    expect(store.undoPick()).toBe(true);
    expect(records(here)[0]).toMatchObject({ id: copy.id, alive: { dark: snow } });
    expect(records(here)[0]).not.toHaveProperty("layout");
    expect(marks(dataset)).toEqual(moving(snow));
    // Atmosphere and Light both None alone: still, over the whole picture, with no layout.
    store.previewLook(look, store.themeRevision(), undefined, null);
    expect(marks(dataset)).toEqual(none);
    expect(
      store.adjustTheme(look, store.themeRevision(), undefined, undefined, null),
    ).toMatchObject({ kept: true });
    store.previewLook(null);
    expect(Object.keys(records(here)[0]!).sort()).toEqual([
      "dark",
      "id",
      "light",
      "look",
      "name",
      "scene",
      "seed",
    ]);
    expect(marks(dataset)).toEqual(none);
    expect(store.undoPick()).toBe(true);
    expect(records(here)[0]).toMatchObject({ id: copy.id, alive: { dark: snow } });
    expect(marks(dataset)).toEqual(moving(snow));
  });

  it("#3522: a system change before its notification cannot save dark's weather on light", () => {
    const here = device();
    const { store, host } = here.window();
    store.chooseExtended(true);
    store.chooseTheme("lagoon");
    store.chooseMode("system");
    const revision = store.themeRevision();
    const side = store.shownMode();
    expect(side).toBe("dark");
    const before = here.storage.get("saved-themes");
    store.previewLook(DEFAULT_LOOK, revision, undefined, snow);
    // The media query already matches, but its change listener hasn't run yet.
    host.systemLight = () => true;
    expect(store.shownMode()).toBe("light");
    expect(store.adjustTheme(DEFAULT_LOOK, revision, undefined, undefined, snow, side)).toEqual({
      refused: SELECTION_CHANGED,
    });
    expect(here.storage.get("saved-themes")).toBe(before);
  });

  it("#3522: None alone stops the shown side only, for a gallery theme's copy and a copy's Save; the other side keeps its own", () => {
    const here = device();
    const { store, dataset } = here.window();
    const other = here.window();
    store.chooseExtended(true);
    store.chooseTheme("lagoon");
    store.chooseMode("dark");
    // Save copy from Lagoon with dark's glints stopped alone: light keeps its own.
    store.previewLook(DEFAULT_LOOK, store.themeRevision(), undefined, null);
    expect(marks(dataset)).toEqual(none);
    expect(
      store.adjustTheme(DEFAULT_LOOK, store.themeRevision(), undefined, undefined, null),
    ).toMatchObject({ kept: true });
    store.previewLook(null);
    const [copy] = records(here);
    expect(copy).toMatchObject({ name: "Lagoon copy", scene: "isle", alive: { light: glints } });
    expect(copy).not.toHaveProperty("layout");
    expect(marks(dataset)).toEqual(none);
    store.chooseMode("light");
    expect(marks(dataset)).toEqual(moving(glints));
    // Another window and a reload show the same.
    other.deliver();
    expect(marks(other.dataset)).toEqual(moving(glints));
    const reloaded = here.window();
    expect(reloaded.store.shownTheme().alive).toEqual({ light: glints });
    expect(marks(reloaded.dataset)).toEqual(moving(glints));
    // The copy's Save with light's stopped alone too: nothing moves, and the field is gone.
    store.previewLook(DEFAULT_LOOK, store.themeRevision(), undefined, null);
    expect(marks(dataset)).toEqual(none);
    expect(
      store.adjustTheme(DEFAULT_LOOK, store.themeRevision(), undefined, undefined, null),
    ).toMatchObject({ kept: true });
    store.previewLook(null);
    expect(records(here)[0]).toMatchObject({ id: copy!.id, scene: "isle" });
    expect(records(here)[0]).not.toHaveProperty("alive");
    expect(records(here)[0]).not.toHaveProperty("layout");
    expect(marks(dataset)).toEqual(none);
    // Undo puts light's back.
    expect(store.undoPick()).toBe(true);
    expect(records(here)[0]).toMatchObject({ id: copy!.id, alive: { light: glints } });
    expect(marks(dataset)).toEqual(moving(glints));
    store.chooseMode("dark");
    expect(marks(dataset)).toEqual(none);
  });

  it("#3522: Atmosphere or Light changed alone on a side that moves is saved for that side, with no layout", () => {
    const { here, page, copy } = oceanCopy();
    const { store, dataset } = page;
    const rain = { effect: "rain", aura: "none" } as const;
    // Tried: the chat changes at once.
    store.previewLook(look, store.themeRevision(), undefined, rain);
    expect(marks(dataset)).toEqual(moving(rain));
    expect(
      store.adjustTheme(look, store.themeRevision(), undefined, undefined, rain),
    ).toMatchObject({ kept: true });
    store.previewLook(null);
    expect(records(here)[0]).toMatchObject({ id: copy.id, alive: { dark: rain } });
    expect(records(here)[0]).not.toHaveProperty("layout");
    expect(marks(dataset)).toEqual(moving(rain));
    // Light added beside it, on the same side.
    const lit = { effect: "rain", aura: "glints" } as const;
    store.adjustTheme(look, store.themeRevision(), undefined, undefined, lit);
    expect(records(here)[0]).toMatchObject({ alive: { dark: lit } });
    expect(marks(dataset)).toEqual(moving(lit));
    // Light, where nothing moved, is untouched.
    store.chooseMode("light");
    expect(marks(dataset)).toEqual(none);
    expect(records(here)[0]!.alive).not.toHaveProperty("light");
  });

  it("#3519: Delete and Undo, another window and a reload keep it", () => {
    const here = device();
    const first = here.window();
    const second = here.window();
    first.store.chooseExtended(true);
    first.store.chooseTheme("ocean");
    first.store.chooseMode("dark");
    const kept = first.store.adjustTheme(look, first.store.themeRevision());
    if ("refused" in kept) throw new Error(kept.refused);
    const written = here.storage.get("saved-themes");
    // The other window, open all along, takes it in and shows it moving.
    second.deliver();
    expect(second.store.shownTheme()).toMatchObject({ id: kept.theme.id, alive: { dark: snow } });
    expect(marks(second.dataset)).toEqual(moving(snow));
    // Deleted, and back with Undo: the same record, moving again.
    const removed = first.store.deleteTheme(kept.theme.id)!;
    expect(marks(first.dataset)).toEqual(moving({ effect: "none", aura: "glints" }));
    expect(first.store.restoreTheme(removed)).toBe(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    expect(marks(first.dataset)).toEqual(moving(snow));
    second.deliver();
    expect(marks(second.dataset)).toEqual(moving(snow));
    // A new window, as after a reload.
    const reloaded = here.window();
    expect(reloaded.store.shownTheme()).toEqual(first.store.shownTheme());
    expect(marks(reloaded.dataset)).toEqual(moving(snow));
  });

  it("#3519: Studio: a copy keeps the original's until a framing or drawing replaces its picture, and Undo puts it back", () => {
    const here = device();
    const { store, dataset } = here.window();
    const studio = storeHost(store);
    store.chooseExtended(true);
    store.chooseTheme("ocean");
    store.chooseMode("dark");
    // Refining a gallery theme makes a copy with its picture: the original's snow comes too.
    const copied = studio.refine({ ...studio.current(true), name: "Fjord" });
    expect(copied).toMatchObject({ copied: true });
    expect(records(here)[0]).toMatchObject({ scene: "alpine", alive: { dark: snow } });
    expect(marks(dataset)).toEqual(moving(snow));
    // Its colours refined again: kept.
    const draft = studio.current(true);
    expect(studio.refine({ ...draft, dark: { ...draft.dark, accent: "#3a7bd5" } })).toMatchObject({
      copied: false,
    });
    expect(records(here)[0]).toMatchObject({ alive: { dark: snow } });
    const before = records(here)[0];
    // A framing from Studio: the framing's own, and nothing of the copy's stored.
    const layout = { ...DEFAULT_LAYOUT, frame: "full", ...snow } as const;
    const framed = studio.refine({ ...studio.current(true), change: "ui", layout });
    if ("refused" in framed) throw new Error(framed.refused);
    expect(records(here)[0]).toMatchObject({ layout });
    expect(records(here)[0]).not.toHaveProperty("alive");
    expect(marks(dataset)).toMatchObject({ sceneAlive: undefined, sceneFrame: "full" });
    expect(framed.undo()).toBeUndefined();
    expect(records(here)[0]).toEqual(before);
    // A drawing replaces the picture: the snow belonged to the scene it came with.
    const drawn = studio.refine({ ...studio.current(true), change: "art", art: ART });
    if ("refused" in drawn) throw new Error(drawn.refused);
    expect(records(here)[0]).toHaveProperty("art");
    expect(records(here)[0]).not.toHaveProperty("alive");
    expect(marks(dataset)).toEqual(none);
    expect(drawn.undo()).toBeUndefined();
    expect(records(here)[0]).toEqual(before);
    expect(marks(dataset)).toEqual(moving(snow));
    // A gallery theme refined with a framing, as Studio's answers come: a copy with none of it.
    store.chooseTheme("lagoon");
    const copiedFramed = studio.refine({ ...studio.current(true), name: "Cove", layout });
    expect(copiedFramed).toMatchObject({ copied: true });
    expect(records(here)[0]).toMatchObject({ name: "Lagoon copy", scene: "isle", layout });
    expect(records(here)[0]).not.toHaveProperty("alive");
    store.chooseTheme(before!.id as string);
    // Saved aside from the copy, a new design brings none of it.
    const aside = studio.saveAside!({ ...studio.current(true), name: "Aside" }, store.shownTheme());
    if ("refused" in aside) throw new Error(aside.refused);
    expect(store.get().saved.find((theme) => theme.id === aside.target)).not.toHaveProperty(
      "alive",
    );
  });

  /** A new device's window with Extended on, where a file is imported. */
  const elsewhere = () => {
    const there = device();
    const page = there.window();
    page.store.chooseExtended(true);
    page.store.chooseMode("dark");
    return { there, page };
  };

  it("#3528: an Ocean copy's file carries its snow: imported, dark snows over its whole picture and light is still", () => {
    const { copy } = oceanCopy();
    const text = themeFileText(copy, "dark");
    expect(JSON.parse(text)).toMatchObject({ scene: "alpine", look, alive: { dark: snow } });
    expect(fileKind(text)).toBe("clawtrate");
    const { there, page } = elsewhere();
    expect(page.store.importTheme(text)).toMatchObject({ ok: true, line: "Imported Ocean copy." });
    expect(records(there)[0]).toMatchObject({ scene: "alpine", look, alive: { dark: snow } });
    expect(records(there)[0]).not.toHaveProperty("layout");
    expect(marks(page.dataset)).toEqual(moving(snow));
    page.store.chooseMode("light");
    expect(marks(page.dataset)).toEqual(none);
    // Exported again from there: the same file.
    expect(themeFileText(page.store.shownTheme(), "dark")).toBe(text);
  });

  it("#3528: a copy with one side only travels with that side", () => {
    const here = device();
    const { store } = here.window();
    store.chooseExtended(true);
    store.chooseTheme("lagoon");
    store.chooseMode("dark");
    store.adjustTheme(DEFAULT_LOOK, store.themeRevision(), undefined, undefined, null);
    const text = themeFileText(store.shownTheme(), "light");
    expect(JSON.parse(text).alive).toEqual({ light: glints });
    const { there, page } = elsewhere();
    expect(page.store.importTheme(text)).toMatchObject({ ok: true, line: "Imported Lagoon copy." });
    expect(records(there)[0]).toMatchObject({ scene: "isle", alive: { light: glints } });
    expect(marks(page.dataset)).toEqual(none);
    page.store.chooseMode("light");
    expect(marks(page.dataset)).toEqual(moving(glints));
  });

  for (const [name, alive] of [
    ["an unknown Atmosphere", { dark: { effect: "hail", aura: "none" } }],
    ["a third key", { dark: snow, dusk: snow }],
    ["a still side", { dark: { effect: "none", aura: "none" } }],
    ["a number", 7],
  ] as const)
    it(`#3528: a file with ${name} imports the rest of the theme, still, with the usual line`, () => {
      const { copy } = oceanCopy();
      const text = JSON.stringify({ ...JSON.parse(themeFileText(copy, "dark")), alive });
      expect(fileKind(text)).toBe("clawtrate");
      expect(readThemeFile(text)).not.toHaveProperty("alive");
      // The same file with a field it can read carries it.
      expect(readThemeFile(themeFileText(copy, "dark"))).toMatchObject({ alive: { dark: snow } });
      const { there, page } = elsewhere();
      expect(page.store.importTheme(text)).toMatchObject({
        ok: true,
        line: "Imported Ocean copy.",
      });
      expect(records(there)[0]).toMatchObject({ scene: "alpine", look });
      expect(records(there)[0]).not.toHaveProperty("alive");
      expect(marks(page.dataset)).toEqual(none);
    });

  it("#3528: a file with the field but no drawn scene imports the theme still", () => {
    const { copy } = oceanCopy();
    const { scene: _scene, ...file } = JSON.parse(themeFileText(copy, "dark")) as Record<
      string,
      unknown
    >;
    const text = JSON.stringify(file);
    expect(readThemeFile(text)).not.toHaveProperty("alive");
    // With its scene, the same file carries it.
    expect(readThemeFile(JSON.stringify({ ...file, scene: "alpine" }))).toMatchObject({
      alive: { dark: snow },
    });
    const { there, page } = elsewhere();
    expect(page.store.importTheme(text)).toMatchObject({ ok: true, line: "Imported Ocean copy." });
    expect(records(there)[0]).toMatchObject({ look });
    expect(records(there)[0]).not.toHaveProperty("alive");
    expect(marks(page.dataset)).toEqual(none);
  });

  it("#3528: a file with the field and a picture imports the picture without it", () => {
    const { copy } = oceanCopy();
    const text = themeFileText(copy, "dark");
    const picture = { wallpaper: "a".repeat(64), wallpaperContrast: "original" } as const;
    // Read alone, the file carries it; the picture that comes with it replaces it.
    expect(readThemeFile(text)).toMatchObject({ alive: { dark: snow } });
    const { there, page } = elsewhere();
    expect(page.store.importTheme(text, picture)).toMatchObject({
      ok: true,
      line: "Imported Ocean copy.",
    });
    expect(records(there)[0]).toMatchObject(picture);
    expect(records(there)[0]).not.toHaveProperty("alive");
    // A file that names a picture on a device is read without the picture, and its light or
    // weather beside that picture is left out too.
    const named = JSON.stringify({ ...JSON.parse(text), ...picture });
    expect(readThemeFile(named)).toMatchObject({ ok: true, scene: "alpine" });
    expect(readThemeFile(named)).not.toHaveProperty("wallpaper");
    expect(readThemeFile(named)).not.toHaveProperty("alive");
  });

  it("#3528: the same file imported twice gives two copies, each with its snow", () => {
    const { copy } = oceanCopy();
    const text = themeFileText(copy, "dark");
    const { there, page } = elsewhere();
    expect(page.store.importTheme(text)).toMatchObject({ ok: true, line: "Imported Ocean copy." });
    expect(page.store.importTheme(text)).toMatchObject({
      ok: true,
      line: "Imported Ocean copy 2.",
    });
    const [second, first] = records(there);
    expect(first).toMatchObject({ name: "Ocean copy", alive: { dark: snow } });
    expect(second).toMatchObject({ name: "Ocean copy 2", alive: { dark: snow } });
    expect(second!.id).not.toBe(first!.id);
    expect(marks(page.dataset)).toEqual(moving(snow));
  });

  it("#3519: an older app's colour-only rewrite gets it back from the backup", () => {
    const { here, copy } = oceanCopy();
    // As v0.2.58 to v0.2.73 rewrite the list: names, colours and the designer's mark alone.
    const [{ id, name, light, dark }] = records(here) as [Record<string, unknown>];
    here.storage.set("saved-themes", JSON.stringify([{ id, name, light, dark }]));
    const { store, dataset } = here.window();
    expect(store.shownTheme()).toEqual(copy);
    expect(marks(dataset)).toEqual(moving(snow));
  });

  it("#3519: a newer app's light or weather stays on disk as it was across a rename, and the copy is still", () => {
    const { here } = oceanCopy();
    const [record] = records(here) as [Record<string, unknown>];
    const newer = { dark: { effect: "hail", aura: "none" }, light: snow };
    here.storage.set("saved-themes", JSON.stringify([{ ...record, alive: newer }]));
    const { store, dataset } = here.window();
    expect(store.shownTheme()).not.toHaveProperty("alive");
    expect(store.shownTheme()).toMatchObject({ scene: "alpine", look });
    for (const mode of ["dark", "light"] as const) {
      store.chooseMode(mode);
      expect(marks(dataset), mode).toEqual(none);
    }
    store.saveTheme({ ...store.shownTheme(), name: "Peaks" });
    const [renamed] = records(here);
    expect(renamed).toMatchObject({ name: "Peaks", scene: "alpine" });
    expect(JSON.stringify(renamed!.alive)).toBe(JSON.stringify(newer));
    expect(marks(dataset)).toEqual(none);
  });

  /** The page's interface look marks; none for a plain theme. */
  const looks = (dataset: Record<string, string | undefined>) =>
    Object.fromEntries(
      LOOK_FIELDS.map((field) => [
        field,
        dataset["look" + field[0]!.toUpperCase() + field.slice(1)],
      ]),
    );
  const plainLooks = Object.fromEntries(LOOK_FIELDS.map((field) => [field, undefined]));
  const gallery = (id: string) => THEMES.find((theme) => theme.id === id)!;
  /** What `theme` draws in the chat, in both appearances. */
  const pictures = (theme: Theme) =>
    (["dark", "light"] as const).map((mode) => landscape(theme, mode));
  /** Gallery theme `id` duplicated on a window with Extended on, the copy in use. */
  const duplicated = (id: string, here = device()) => {
    const page = here.window();
    page.store.chooseExtended(true);
    const copy = page.store.duplicateTheme(id);
    if (!copy || "refused" in copy) throw new Error("not copied");
    return { here, page, copy };
  };

  for (const [id, scene] of [
    ["clawtrate", "harbor"],
    ["sundown", "cape"],
    ["iris", "night"],
    ["ocean", "alpine"],
    ["grove", "pines"],
    ["ember", "desert"],
    ["downtown", "city"],
    ["blossom", "petals"],
    ["moonrise", "night"],
    ["lagoon", "isle"],
    ["solstice", "alpine"],
    ["graphite", "peaks"],
    ["orchid", "petals"],
    ["afterglow", "isle"],
  ] as const)
    it(`#3533: Duplicate of ${id} keeps its subject, the default look and its own light or weather, and draws the original's picture`, () => {
      const original = gallery(id);
      const { here, page, copy } = duplicated(id);
      const [record] = records(here);
      const { light, dark } = record as Record<string, unknown>;
      expect(record).toEqual({
        id: copy.id,
        name: `${original.name} copy`,
        light,
        dark,
        scene,
        seed: landscape(original, "dark").seed,
        look: DEFAULT_LOOK,
        ...(original.alive && { alive: original.alive }),
      });
      expect(page.store.shownTheme()).toEqual({ ...copy, saved: true });
      expect(hasScene(copy)).toBe(true);
      expect(pictures(copy)).toEqual(pictures(original));
    });

  for (const [id, alive] of [
    ["ocean", { dark: snow }],
    ["lagoon", { light: glints, dark: glints }],
    ["clawtrate", { light: glints, dark: glints }],
  ] as const)
    it(`#3533: Duplicate of ${id} looks as the original in the chat: its look, and its light or weather on the same sides`, () => {
      const { page, copy } = duplicated(id);
      const { store, dataset } = page;
      for (const mode of ["dark", "light"] as const) {
        store.chooseMode(mode);
        expect(marks(dataset), mode).toEqual(moving(alive[mode as keyof typeof alive]));
        expect(looks(dataset), mode).toEqual(DEFAULT_LOOK);
        // The same marks as the original's.
        store.chooseTheme(id);
        expect(marks(dataset), `${id} in ${mode}`).toEqual(
          moving(alive[mode as keyof typeof alive]),
        );
        expect(looks(dataset), `${id} in ${mode}`).toEqual(DEFAULT_LOOK);
        store.chooseTheme(copy.id);
      }
    });

  for (const id of ["sundown", "graphite"])
    it(`#3533: Duplicate of ${id}, which moves on neither side, keeps its picture and look with no light or weather`, () => {
      const { here, page, copy } = duplicated(id);
      expect(records(here)[0]).not.toHaveProperty("alive");
      expect(records(here)[0]).toMatchObject({ scene: landscape(gallery(id), "dark").scene });
      expect(pictures(copy)).toEqual(pictures(gallery(id)));
      for (const mode of ["dark", "light"] as const) {
        page.store.chooseMode(mode);
        expect(marks(page.dataset), mode).toEqual(none);
        expect(looks(page.dataset), mode).toEqual(DEFAULT_LOOK);
      }
    });

  it("#3533: Duplicate of Sundown and of Downtown draws the original's own painting, not the mixed one", () => {
    for (const id of ["sundown", "downtown"]) {
      const { copy } = duplicated(id);
      // As Duplicate wrote them before: the subject alone, which draws it in mixed colours.
      const { look: _look, ...before } = copy;
      expect(pictures(before)).not.toEqual(pictures(gallery(id)));
      expect(pictures(copy), id).toEqual(pictures(gallery(id)));
    }
  });

  it("#3533: Duplicate's copy is Adjust's Save copy with nothing changed, but for its name and id", () => {
    const { here, copy } = duplicated("ocean");
    const page = here.window();
    page.store.chooseTheme("ocean");
    page.store.chooseMode("light");
    const adjusted = page.store.adjustTheme(DEFAULT_LOOK, page.store.themeRevision());
    if ("refused" in adjusted) throw new Error(adjusted.refused);
    const [byAdjust, byDuplicate] = records(here);
    expect(byAdjust).toEqual({ ...byDuplicate, id: adjusted.theme.id, name: "Ocean copy 2" });
    expect(copy.id).not.toBe(adjusted.theme.id);
  });

  it("#3533: two Duplicates one after another, and a Duplicate of a Duplicate, each keep the original's", () => {
    const { here, page, copy } = duplicated("ocean");
    const second = page.store.duplicateTheme("ocean");
    if (!second || "refused" in second) throw new Error("not copied");
    const third = page.store.duplicateTheme(copy.id);
    if (!third || "refused" in third) throw new Error("not copied");
    expect([third.name, second.name, copy.name]).toEqual([
      "Ocean copy copy",
      "Ocean copy 2",
      "Ocean copy",
    ]);
    expect(new Set([copy.id, second.id, third.id]).size).toBe(3);
    const strip = ({ id: _id, name: _name, ...rest }: Record<string, unknown>) => rest;
    const [a, b, c] = records(here).map(strip);
    expect(a).toEqual(c);
    expect(b).toEqual(c);
    expect(c).toMatchObject({ scene: "alpine", look: DEFAULT_LOOK, alive: { dark: snow } });
    for (const each of [copy, second, third]) {
      page.store.chooseTheme(each.id);
      expect(marks(page.dataset), each.name).toEqual(moving(snow));
      expect(pictures(each)).toEqual(pictures(gallery("ocean")));
    }
  });

  it("#3533: with Extended off, Duplicate stores the same and nothing changes on the page until it is on", () => {
    const here = device();
    const { store, dataset } = here.window();
    store.chooseExtended(false);
    store.chooseTheme("ocean");
    expect(store.duplicateTheme("ocean")).toMatchObject({ name: "Ocean copy" });
    expect(records(here)[0]).toMatchObject({
      scene: "alpine",
      look: DEFAULT_LOOK,
      alive: { dark: snow },
    });
    expect(marks(dataset)).toEqual(none);
    expect(looks(dataset)).toEqual(plainLooks);
    store.chooseExtended(true);
    expect(marks(dataset)).toEqual(moving(snow));
    expect(looks(dataset)).toEqual(DEFAULT_LOOK);
  });

  it("#3533: a copy Duplicate made before reads, draws and writes exactly as it did", () => {
    const here = device();
    const first = here.window();
    first.store.chooseTheme("ocean");
    // As Duplicate kept a copy of Ocean before: its name and colours only.
    const before = first.store.saveTheme({ ...gallery("ocean"), id: "", name: "Ocean copy" });
    if ("refused" in before) throw new Error(before.refused);
    expect(Object.keys(records(here)[0]!).sort()).toEqual(["dark", "id", "light", "name"]);
    const written = here.storage.get("saved-themes");
    const { store, dataset } = here.window();
    store.chooseExtended(true);
    store.chooseTheme(before.theme.id);
    expect(store.shownTheme()).toEqual(before.theme);
    expect(hasScene(store.shownTheme())).toBe(false);
    for (const mode of ["dark", "light"] as const) {
      store.chooseMode(mode);
      expect(marks(dataset), mode).toEqual(none);
      expect(looks(dataset), mode).toEqual(plainLooks);
    }
    store.chooseExtended(false);
    store.chooseExtended(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    // Its own Duplicate stays a colours-only copy.
    expect(store.duplicateTheme(before.theme.id)).toMatchObject({ name: "Ocean copy copy" });
    expect(Object.keys(records(here)[0]!).sort()).toEqual(["dark", "id", "light", "name"]);
    expect(looks(dataset)).toEqual(plainLooks);
  });

  it("#3533: Delete and Undo, another window and a reload keep a Duplicate's picture, look and snow", () => {
    const here = device();
    const second = here.window();
    const { page, copy } = duplicated("ocean", here);
    const first = page;
    first.store.chooseMode("dark");
    const written = here.storage.get("saved-themes");
    second.deliver();
    expect(second.store.shownTheme()).toEqual({ ...copy, saved: true });
    expect(marks(second.dataset)).toEqual(moving(snow));
    expect(looks(second.dataset)).toEqual(DEFAULT_LOOK);
    const removed = first.store.deleteTheme(copy.id)!;
    expect(first.store.restoreTheme(removed)).toBe(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    expect(marks(first.dataset)).toEqual(moving(snow));
    second.deliver();
    expect(marks(second.dataset)).toEqual(moving(snow));
    const reloaded = here.window();
    expect(reloaded.store.shownTheme()).toEqual(first.store.shownTheme());
    expect(marks(reloaded.dataset)).toEqual(moving(snow));
    expect(looks(reloaded.dataset)).toEqual(DEFAULT_LOOK);
  });

  for (const [id, alive] of [
    ["clawtrate", { light: glints, dark: glints }],
    ["ocean", { dark: snow }],
  ] as const)
    for (const choice of [null, true, false] as const)
      it(`#3533: Duplicate of ${id} with the Extended switch ${choice === null ? "unset" : choice ? "on" : "off"} leaves the page as it was`, () => {
        const here = device();
        const { store, dataset } = here.window();
        if (choice !== null) store.chooseExtended(choice);
        store.chooseTheme(id);
        store.chooseMode("dark");
        const before = { marks: marks(dataset), looks: looks(dataset) };
        expect(store.duplicateTheme(id)).toMatchObject({ name: `${gallery(id).name} copy` });
        expect({ marks: marks(dataset), looks: looks(dataset) }).toEqual(before);
        // Unset, the app's own theme is plain, so its copy keeps colours only, as before. Any
        // other gallery theme, or the switch set either way: the picture, look and weather.
        const plain = choice === null && id === "clawtrate";
        const [record] = records(here);
        if (plain) {
          expect(Object.keys(record!).sort()).toEqual(["dark", "id", "light", "name"]);
          expect(before).toEqual({ marks: none, looks: plainLooks });
        } else {
          const { id: _id, name: _name, light: _light, dark: _dark, ...settings } = record!;
          expect(settings).toEqual({
            scene: landscape(gallery(id), "dark").scene,
            seed: landscape(gallery(id), "dark").seed,
            look: DEFAULT_LOOK,
            alive,
          });
          expect(before).toEqual(
            choice === false
              ? { marks: none, looks: plainLooks }
              : { marks: moving(alive.dark), looks: DEFAULT_LOOK },
          );
        }
      });

  it("#3533: with the switch unset, Clawtrate's colours-only copy stays plain once Extended is on", () => {
    const here = device();
    const { store, dataset } = here.window();
    const copy = store.duplicateTheme("clawtrate");
    if (!copy || "refused" in copy) throw new Error("not copied");
    store.chooseExtended(true);
    expect(store.shownTheme().id).toBe(copy.id);
    expect({ marks: marks(dataset), looks: looks(dataset) }).toEqual({
      marks: none,
      looks: plainLooks,
    });
    store.chooseTheme("clawtrate");
    expect(marks(dataset)).toEqual(moving(glints));
  });

  it("#3533: a Duplicate's theme file carries its subject, look and snow", () => {
    const { copy } = duplicated("ocean");
    const file = JSON.parse(themeFileText(copy, "dark")) as Record<string, unknown>;
    expect(file).toMatchObject({ scene: "alpine", look: DEFAULT_LOOK, alive: { dark: snow } });
    expect(readThemeFile(themeFileText(copy, "dark"))).toMatchObject({
      scene: "alpine",
      look: DEFAULT_LOOK,
      alive: { dark: snow },
    });
  });

  /** A new accent on both sides, as the panel's colour field gives one. */
  const ACCENT = "#d94f8a";
  /**
   * Customize a copy of gallery theme `id`, saved as the theme panel saves it: the name it
   * offers, the theme's colours (with `accent` when given) and the side shown.
   */
  const customized = (
    id: string,
    {
      accent,
      page = device().window(),
    }: { accent?: string | undefined; page?: ReturnType<ReturnType<typeof device>["window"]> } = {},
  ) => {
    const original = gallery(id);
    const paint = (mode: "light" | "dark") =>
      accent ? { ...original[mode], accent } : original[mode];
    const kept = page.store.saveCopy(
      original,
      {
        id: "",
        name: page.store.uniqueName(copyStem(original.name)),
        light: paint("light"),
        dark: paint("dark"),
      },
      page.store.shownMode(),
    );
    if ("refused" in kept) throw new Error(kept.refused);
    return kept.theme;
  };
  /** A window with Extended on, as a person who turned it on has it. */
  const extended = (here = device()) => {
    const page = here.window();
    page.store.chooseExtended(true);
    return { here, page };
  };
  const settingsOf = ({
    id: _id,
    name: _name,
    light: _l,
    dark: _d,
    ...rest
  }: Record<string, unknown>) => rest;

  for (const id of THEMES.map((theme) => theme.id))
    it(`#3568: Customize a copy of ${id} with only a new name keeps what its Duplicate keeps, and draws the original's picture`, () => {
      const { here, page } = extended();
      const copy = customized(id, { page });
      const [record] = records(here);
      const duplicate = duplicated(id).here;
      expect(settingsOf(record!)).toEqual(settingsOf(records(duplicate)[0]!));
      expect({ light: record!.light, dark: record!.dark }).toEqual({
        light: records(duplicate)[0]!.light,
        dark: records(duplicate)[0]!.dark,
      });
      expect(record).toMatchObject({ id: copy.id, name: `${gallery(id).name} copy` });
      expect(page.store.shownTheme()).toEqual({ ...copy, saved: true });
      expect(pictures(copy)).toEqual(pictures(gallery(id)));
    });

  it("#3568: Customize a copy with a new accent keeps the subject, look and snow, and draws its own colours", () => {
    const { here, page } = extended();
    const copy = customized("ocean", { page, accent: ACCENT });
    expect(settingsOf(records(here)[0]!)).toEqual({
      scene: "alpine",
      seed: landscape(gallery("ocean"), "dark").seed,
      look: DEFAULT_LOOK,
      alive: { dark: snow },
    });
    expect(records(here)[0]).toMatchObject({ dark: { accent: ACCENT }, light: { accent: ACCENT } });
    const [dark, light] = pictures(copy);
    const [oceanDark, oceanLight] = pictures(gallery("ocean"));
    expect([dark!.scene, light!.scene]).toEqual(["alpine", "alpine"]);
    expect(dark).not.toEqual(oceanDark);
    expect(light).not.toEqual(oceanLight);
    // Drawn as every saved scene is: the subject in the theme's own colours.
    const { look: _look, ...unlooked } = copy;
    expect(dark).toEqual(landscape(unlooked, "dark"));
  });

  for (const [id, alive] of [
    ["ocean", { dark: snow }],
    ["lagoon", { light: glints, dark: glints }],
    ["clawtrate", { light: glints, dark: glints }],
  ] as const)
    for (const accent of [undefined, ACCENT])
      it(`#3568: Customize a copy of ${id}${accent ? " with a new accent" : ""} moves on the original's sides, with its look`, () => {
        const { page } = extended();
        const copy = customized(id, { page, accent });
        expect(page.store.shownTheme().id).toBe(copy.id);
        for (const mode of ["dark", "light"] as const) {
          page.store.chooseMode(mode);
          expect(marks(page.dataset), mode).toEqual(moving(alive[mode as keyof typeof alive]));
          expect(looks(page.dataset), mode).toEqual(DEFAULT_LOOK);
        }
      });

  for (const id of ["sundown", "graphite"])
    it(`#3568: Customize a copy of ${id}, which moves on neither side, keeps its picture and look with no light or weather`, () => {
      const { here, page } = extended();
      const copy = customized(id, { page });
      expect(records(here)[0]).not.toHaveProperty("alive");
      expect(records(here)[0]).toMatchObject({
        scene: landscape(gallery(id), "dark").scene,
        look: DEFAULT_LOOK,
      });
      expect(pictures(copy)).toEqual(pictures(gallery(id)));
      for (const mode of ["dark", "light"] as const) {
        page.store.chooseMode(mode);
        expect(marks(page.dataset), mode).toEqual(none);
        expect(looks(page.dataset), mode).toEqual(DEFAULT_LOOK);
      }
    });

  it("#3568: two Customize copies one after another each get their own id and the same picture", () => {
    const { here, page } = extended();
    const first = customized("ocean", { page, accent: ACCENT });
    const second = customized("ocean", { page, accent: ACCENT });
    expect([second.name, first.name]).toEqual(["Ocean copy 2", "Ocean copy"]);
    expect(second.id).not.toBe(first.id);
    const [b, a] = records(here).map(settingsOf);
    expect(a).toEqual(b);
    // The same subject in the same colours, both with the original's details.
    expect(pictures(second)).toEqual(pictures(first));
    for (const each of [first, second]) {
      page.store.chooseTheme(each.id);
      expect(marks(page.dataset), each.name).toEqual(moving(snow));
    }
  });

  it("#3568: takes the theme the panel opened on, even when another window changes the theme in use", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean");
    const other = here.window();
    other.store.chooseTheme("lagoon");
    // Opened on Ocean; Lagoon is in use by the time Save is pressed, its event not heard yet.
    page.sync();
    const copy = customized("ocean", { page });
    expect(copy.name).toBe("Ocean copy");
    expect(settingsOf(records(here)[0]!)).toEqual({
      scene: "alpine",
      seed: landscape(gallery("ocean"), "dark").seed,
      look: DEFAULT_LOOK,
      alive: { dark: snow },
    });
    expect(pictures(copy)).toEqual(pictures(gallery("ocean")));
  });

  it("#3568: reads nothing of the side shown: a copy saved after the appearance switches is the same", () => {
    const { here, page } = extended();
    page.store.chooseMode("dark");
    customized("lagoon", { page, accent: ACCENT });
    page.store.chooseMode("light");
    customized("lagoon", { page, accent: ACCENT });
    const [light, dark] = records(here);
    expect(settingsOf(light!)).toEqual(settingsOf(dark!));
    expect({ light: light!.light, dark: light!.dark }).toEqual({
      light: dark!.light,
      dark: dark!.dark,
    });
  });

  it("#3568: is checked for readable text with Extended on, and a refusal leaves storage and the selection as they were", () => {
    const { here, page } = extended();
    page.store.chooseTheme("lagoon");
    const before = new Map(here.storage);
    const shown = page.store.shownTheme();
    const picks = page.store.picks();
    const checked: string[] = [];
    page.host.checkScene = (theme, mode) => {
      checked.push(`${theme.scene} ${mode}`);
      return mode === "dark" ? "Text would be hard to read." : undefined;
    };
    const original = gallery("ocean");
    expect(
      page.store.saveCopy(
        original,
        {
          id: "",
          name: "Ocean copy",
          light: original.light,
          dark: { ...original.dark, accent: ACCENT },
        },
        "dark",
      ),
    ).toEqual({ refused: "Text would be hard to read." });
    expect(checked).toEqual(["alpine light", "alpine dark"]);
    expect(here.storage).toEqual(before);
    expect(page.store.shownTheme()).toEqual(shown);
    expect(page.store.picks()).toEqual(picks);
    // With Extended off nothing is drawn, so nothing is checked.
    page.store.chooseExtended(false);
    checked.length = 0;
    expect(customized("ocean", { page, accent: ACCENT }).name).toBe("Ocean copy");
    expect(checked).toEqual([]);
  });

  it("#3568: adds nothing to Undo: Delete, then Undo, is the way back", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean");
    expect(page.store.picks()).not.toEqual([]);
    const copy = customized("ocean", { page, accent: ACCENT });
    // As every new theme is: nothing to step back to.
    expect(page.store.picks()).toEqual([]);
    const written = here.storage.get("saved-themes");
    const removed = page.store.deleteTheme(copy.id)!;
    expect(page.store.restoreTheme(removed)).toBe(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    expect(marks(page.dataset)).toEqual(moving(snow));
  });

  it("#3568: with Extended off, a copy stores the same and nothing is drawn until it is on", () => {
    const here = device();
    const page = here.window();
    page.store.chooseExtended(false);
    customized("ocean", { page, accent: ACCENT });
    expect(settingsOf(records(here)[0]!)).toEqual({
      scene: "alpine",
      seed: landscape(gallery("ocean"), "dark").seed,
      look: DEFAULT_LOOK,
      alive: { dark: snow },
    });
    expect(marks(page.dataset)).toEqual(none);
    expect(looks(page.dataset)).toEqual(plainLooks);
    page.store.chooseExtended(true);
    expect(marks(page.dataset)).toEqual(moving(snow));
    expect(looks(page.dataset)).toEqual(DEFAULT_LOOK);
  });

  it("#3568: another window and a reload show a Customize copy's picture, look and snow", () => {
    const { here, page } = extended();
    const second = here.window();
    page.store.chooseMode("dark");
    const copy = customized("ocean", { page, accent: ACCENT });
    second.deliver();
    expect(second.store.shownTheme()).toEqual({ ...copy, saved: true });
    expect(marks(second.dataset)).toEqual(moving(snow));
    expect(looks(second.dataset)).toEqual(DEFAULT_LOOK);
    const reloaded = here.window();
    expect(reloaded.store.shownTheme()).toEqual({ ...copy, saved: true });
    expect(marks(reloaded.dataset)).toEqual(moving(snow));
    const file = readThemeFile(themeFileText(copy, "dark"));
    expect(file).toMatchObject({ scene: "alpine", look: DEFAULT_LOOK, alive: { dark: snow } });
  });

  for (const choice of [null, true, false] as const)
    it(`#3568: Customize a copy of clawtrate with the Extended switch ${choice === null ? "unset" : choice ? "on" : "off"} keeps what its Duplicate keeps`, () => {
      const here = device();
      const page = here.window();
      if (choice !== null) page.store.chooseExtended(choice);
      page.store.chooseTheme("clawtrate");
      page.store.chooseMode("dark");
      const before = { marks: marks(page.dataset), looks: looks(page.dataset) };
      customized("clawtrate", { page });
      const [record] = records(here);
      if (choice === null) {
        // Unset, the app's own theme is plain, so its copy keeps colours only, as Duplicate's does.
        expect(Object.keys(record!).sort()).toEqual(["dark", "id", "light", "name"]);
        expect(before).toEqual({ marks: none, looks: plainLooks });
      } else
        expect(settingsOf(record!)).toEqual({
          scene: "harbor",
          seed: landscape(gallery("clawtrate"), "dark").seed,
          look: DEFAULT_LOOK,
          alive: { light: glints, dark: glints },
        });
      expect({ marks: marks(page.dataset), looks: looks(page.dataset) }).toEqual(before);
      const duplicate = device();
      const other = duplicate.window();
      if (choice !== null) other.store.chooseExtended(choice);
      other.store.duplicateTheme("clawtrate");
      expect(settingsOf(record!)).toEqual(settingsOf(records(duplicate)[0]!));
    });

  it("#3568: the switch another window set while the panel was open decides Clawtrate's copy", () => {
    const here = device();
    const page = here.window();
    here.window().store.chooseExtended(true);
    // In storage, its event not heard yet: the save follows it.
    page.sync();
    customized("clawtrate", { page });
    expect(records(here)[0]).toMatchObject({ scene: "harbor", look: DEFAULT_LOOK });
  });

  /** The seed a theme with no kept one draws with: its id's, as every saved scene drew before. */
  const idSeed = (id: string) => {
    let seed = 137;
    for (const letter of id) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
    return seed;
  };
  /** Where `theme`'s details fall on each side. */
  const seeds = (theme: Theme) => pictures(theme).map((art) => art.seed);
  /** A saved Studio design: its own drawn scene and colours, as Studio keeps one. */
  const studioDesign = (page: ReturnType<ReturnType<typeof device>["window"]>, extra = {}) => {
    const iris = gallery("iris");
    const kept = page.store.saveTheme(
      {
        id: "",
        name: "Polar night",
        light: { ...iris.light, accent: "#2f6f9f" },
        dark: { ...iris.dark, accent: "#7fd4ff" },
        scene: "aurora",
        look: { ...DEFAULT_LOOK, font: "editorial" },
        designed: true,
        ...extra,
      },
      "dark",
      "studio",
    );
    if ("refused" in kept) throw new Error(kept.refused);
    return kept.theme;
  };

  for (const edited of ["dark", "light"] as const) {
    const other = edited === "dark" ? "light" : "dark";
    it(`#6509: changing only the ${edited} accent keeps Sundown's ${other} painting through reload and import`, () => {
      const { here, page } = extended();
      const original = gallery("sundown");
      const { light, dark } = original;
      const kept = page.store.saveCopy(
        original,
        { id: "", name: "Coast", light, dark, [edited]: { ...original[edited], accent: ACCENT } },
        edited,
      );
      if ("refused" in kept) throw new Error(kept.refused);
      const reloaded = here.window().store.shownTheme();
      const imported = elsewhere().page.store.importTheme(themeFileText(reloaded, edited));
      if (!imported.ok) throw new Error(imported.line);
      expect(imported.theme.id).not.toBe(kept.theme.id);
      const both = customized("sundown", { accent: ACCENT });
      expect(landscape(both, edited)).not.toEqual(landscape(original, edited));
      expect(pictures(reloaded)).toEqual(pictures(kept.theme));
      expect(pictures(imported.theme)).toEqual(pictures(kept.theme));
      expect(kept.theme[other]).toEqual(original[other]);
      expect(landscape(kept.theme, edited)).toEqual(landscape(both, edited));
      expect(landscape(kept.theme, other)).toEqual(landscape(original, other));
    });
  }

  it("#6509: Studio keeps Ocean's light painting when it refines only the dark accent", () => {
    const { page } = extended();
    page.store.chooseTheme("ocean");
    const studio = storeHost(page.store);
    const draft = studio.current(true);
    const result = studio.refine({
      ...draft,
      change: "ui",
      look: DEFAULT_LOOK,
      layout: DEFAULT_LAYOUT,
      dark: { ...draft.dark, accent: ACCENT },
    });
    expect(result).toMatchObject({ copied: true });
    const copy = page.store.shownTheme();
    expect(seeds(copy)).toEqual(seeds(gallery("ocean")));
    expect(landscape(copy, "dark")).not.toEqual(landscape(gallery("ocean"), "dark"));
    expect(landscape(copy, "light")).toEqual(landscape(gallery("ocean"), "light"));
  });

  it("#6509: editing the second side of an older copy keeps the first side's drawing", () => {
    const { here, page } = extended();
    const original = gallery("sundown");
    const before = page.store.saveTheme({
      id: "",
      name: "Sunset",
      scene: landscape(original, "dark").scene,
      look: DEFAULT_LOOK,
      light: original.light,
      dark: { ...original.dark, accent: ACCENT },
    });
    if ("refused" in before) throw new Error(before.refused);
    const copy = before.theme;
    expect(copy).not.toHaveProperty("seed");
    const edited = page.store.saveTheme({ ...copy, light: { ...copy.light, accent: ACCENT } });
    if ("refused" in edited) throw new Error(edited.refused);
    expect(landscape(edited.theme, "dark")).toEqual(landscape(copy, "dark"));
    expect(seeds(here.window().store.shownTheme())).toEqual(seeds(copy));
  });

  /** A copy of Sundown as 0.2.254 wrote one made before seeds were kept: scene and look, no seed. */
  const OLDER_SUNSET = {
    id: "custom-0123456789abcdef",
    name: "Sunset",
    light: {
      background: "#fff9f4",
      sidebar: "#f6ece6",
      accent: "#ab4626",
      messages: "#ffbe91",
      text: "#2e2030",
      secondary: "#8e62b6",
      raised: "#fde3db",
      muted: "#7b6e68",
      warning: "#fe9a00",
      error: "#fb2c36",
    },
    dark: {
      background: "#15141b",
      sidebar: "#101016",
      accent: "#ffb589",
      messages: "#ffb589",
      text: "#f7f3f2",
      secondary: "#ad87de",
      raised: "#2a1e17",
      muted: "#908582",
      warning: "#fe9a00",
      error: "#fb414a",
    },
    scene: "cape",
    look: DEFAULT_LOOK,
  };
  /** What 0.2.254 drew for it with ACCENT on one side only, recorded from that version. */
  const drew = (day: boolean, colours: string) => {
    const [sky, low, haze, lit, mid, deep, ink] = colours.split(" ");
    const glow = OLDER_SUNSET[day ? "light" : "dark"].secondary;
    return { scene: "cape", seed: 3305809627, glow, day, sky, low, haze, lit, mid, deep, ink };
  };
  const SUNSET_DREW = {
    dark: {
      light: drew(true, "#c1a5a8 #aa5d4f #dbad92 #fffdf1 #a56e5f #9b8191 #645961"),
      dark: drew(false, "#372f4f #9c4b80 #de6291 #f7d8d5 #642b4c #352d4c #0c0e1d"),
    },
    light: {
      light: drew(true, "#cfa8c5 #cb6495 #efb1bc #fffdf1 #be7394 #a282a0 #685a6a"),
      dark: drew(false, "#372f4f #b0817f #ffbc90 #ffecd5 #74564c #352d4c #0c0e1d"),
    },
  };
  for (const changed of ["dark", "light"] as const) {
    const record = { ...OLDER_SUNSET, [changed]: { ...OLDER_SUNSET[changed], accent: ACCENT } };
    const older = () =>
      device({
        "saved-themes": JSON.stringify([record]),
        themes: JSON.stringify({ light: record.id, dark: record.id }),
        extended: "on",
      });

    it(`#6614: an older copy of Sundown with only its ${changed} colors changed opens with the picture it had`, () => {
      const here = older();
      const theme = here.window().store.shownTheme();
      expect(landscape(theme, "light")).toEqual(SUNSET_DREW[changed].light);
      expect(landscape(theme, "dark")).toEqual(SUNSET_DREW[changed].dark);
      // Opening it writes nothing over what was kept.
      expect(records(here)).toEqual([record]);
    });

    for (const side of ["dark", "light"] as const)
      it(`#6614: with only its ${changed} colors changed before, an edit of an older copy's ${side} colors leaves the other picture in place`, () => {
        const other = side === "dark" ? "light" : "dark";
        // A color of its own, then Sundown's own again.
        for (const accent of ["#2f6f9f", gallery("sundown")[side].accent]) {
          const here = older();
          const { store } = here.window();
          const before = store.shownTheme();
          const kept = store.saveTheme({ ...before, [side]: { ...before[side], accent } });
          if ("refused" in kept) throw new Error(kept.refused);
          const reopened = here.window().store.shownTheme();
          expect(reopened[side].accent).toBe(accent);
          expect(landscape(reopened, other)).toEqual(SUNSET_DREW[changed][other]);
          expect(seeds(reopened)).toEqual([3305809627, 3305809627]);
        }
      });
  }

  for (const side of ["dark", "light"] as const)
    it(`#6614: an older copy that still has Sundown's colors keeps its ${side === "dark" ? "Light" : "Dark"} picture when its ${side} colors are edited`, () => {
      const here = device({
        "saved-themes": JSON.stringify([OLDER_SUNSET]),
        themes: JSON.stringify({ light: OLDER_SUNSET.id, dark: OLDER_SUNSET.id }),
        extended: "on",
      });
      const { store } = here.window();
      const before = store.shownTheme();
      expect(pictures(before)).toEqual(pictures(gallery("sundown")));
      const kept = store.saveTheme({ ...before, [side]: { ...before[side], accent: ACCENT } });
      if ("refused" in kept) throw new Error(kept.refused);
      const other = side === "dark" ? "light" : "dark";
      const reopened = here.window().store.shownTheme();
      expect(landscape(reopened, other)).toEqual(landscape(gallery("sundown"), other));
      expect(seeds(reopened)).toEqual(seeds(gallery("sundown")));
    });

  for (const id of THEMES.map((theme) => theme.id))
    it(`#3585: Customize a copy of ${id} with a new accent keeps the original's details, in its own colours`, () => {
      const { here, page } = extended();
      const copy = customized(id, { page, accent: ACCENT });
      expect(records(here)[0]).toMatchObject({ seed: landscape(gallery(id), "dark").seed });
      expect(seeds(copy)).toEqual(seeds(gallery(id)));
      expect(pictures(copy)).not.toEqual(pictures(gallery(id)));
      expect(pictures(copy).map((art) => art.scene)).toEqual(
        pictures(gallery(id)).map((art) => art.scene),
      );
    });

  it("#3585: edited copies of two gallery themes with one subject, look and weather each keep their own original's details", () => {
    for (const [a, b] of [
      ["ocean", "solstice"],
      ["iris", "moonrise"],
      ["blossom", "orchid"],
      ["lagoon", "afterglow"],
    ]) {
      const { page } = extended();
      const first = customized(a!, { page, accent: ACCENT });
      const second = customized(b!, { page, accent: ACCENT });
      expect(first.scene).toBe(second.scene);
      expect(seeds(first), a).toEqual(seeds(gallery(a!)));
      expect(seeds(second), b).toEqual(seeds(gallery(b!)));
      expect(seeds(first)).not.toEqual(seeds(second));
    }
  });

  /** The three ways to save a copy of the gallery theme in use. */
  const COPIES = {
    "Customize a copy": (page: ReturnType<ReturnType<typeof device>["window"]>) =>
      customized(page.store.shownTheme().id, { page, accent: ACCENT }),
    Adjust: ({ store }: ReturnType<ReturnType<typeof device>["window"]>) => {
      const kept = store.adjustTheme({ ...DEFAULT_LOOK, shape: "soft" }, store.themeRevision());
      if ("refused" in kept) throw new Error(kept.refused);
      return kept.theme;
    },
    Duplicate: ({ store }: ReturnType<ReturnType<typeof device>["window"]>) => {
      const copy = store.duplicateTheme(store.shownTheme().id);
      if (!copy || "refused" in copy) throw new Error("not copied");
      return copy;
    },
  };
  for (const [name, save] of Object.entries(COPIES)) {
    for (const side of ["dark", "light"] as const) {
      const other = side === "dark" ? "light" : "dark";
      it(`#6615: ${name} in ${side} leaves Ocean chosen for ${other}, also after reopening`, () => {
        const { here, page } = extended();
        page.store.chooseTheme("ocean", other);
        page.store.chooseTheme("sundown", side);
        const copy = save(page);
        const chosen = { mode: side, [side]: copy.id, [other]: "ocean" };
        expect(page.store.get()).toMatchObject(chosen);
        const reopened = here.window().store;
        expect(reopened.get()).toMatchObject(chosen);
        reopened.chooseMode(other);
        expect(reopened.shownTheme().id).toBe("ocean");
        reopened.chooseMode(side);
        expect(reopened.shownTheme().id).toBe(copy.id);
      });
    }

    it(`#6615: ${name} on System replaces only the theme the system shows`, () => {
      const { here, page } = extended();
      page.store.chooseTheme("ocean", "light");
      page.store.chooseTheme("sundown", "dark");
      page.store.chooseMode("system");
      const copy = save(page);
      expect(here.window().store.get()).toMatchObject({
        mode: "system",
        light: "ocean",
        dark: copy.id,
      });
    });

    it(`#6615: ${name} of one theme used for both appearances is used for both`, () => {
      const { here, page } = extended();
      page.store.chooseTheme("sundown");
      const copy = save(page);
      expect(here.window().store.get()).toMatchObject({ light: copy.id, dark: copy.id });
    });
  }

  it("#6615: a copy saved for Dark and then chosen for both appearances stays chosen for both, and so does its own copy", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean", "light");
    page.store.chooseTheme("sundown", "dark");
    const copy = customized("sundown", { page, accent: ACCENT });
    expect(here.window().store.get()).toMatchObject({ light: "ocean", dark: copy.id });
    page.store.chooseTheme(copy.id);
    expect(here.window().store.get()).toMatchObject({ light: copy.id, dark: copy.id });
    const again = page.store.duplicateTheme(copy.id);
    if (!again || "refused" in again) throw new Error("not copied");
    expect(here.window().store.get()).toMatchObject({ light: again.id, dark: again.id });
  });

  it("#6615: Duplicate of a theme used by neither appearance replaces only the one in use", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean", "light");
    page.store.chooseTheme("sundown", "dark");
    const copy = page.store.duplicateTheme("downtown");
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(here.window().store.get()).toMatchObject({
      mode: "dark",
      light: "ocean",
      dark: copy.id,
    });
  });

  it("#6615: Duplicate of the other appearance's theme leaves that theme chosen there", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean", "light");
    page.store.chooseTheme("sundown", "dark");
    const copy = page.store.duplicateTheme("ocean");
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(here.window().store.get()).toMatchObject({
      mode: "dark",
      light: "ocean",
      dark: copy.id,
    });
  });

  it("#6615: a color change by Studio still uses the theme for both appearances", () => {
    const { page } = extended();
    const { light, dark } = gallery("sundown");
    const mine = page.store.saveTheme({ id: "", name: "Coast", light, dark });
    if ("refused" in mine) throw new Error(mine.refused);
    const { id } = mine.theme;
    page.store.chooseTheme("ocean", "light");
    expect(page.store.get()).toMatchObject({ light: "ocean", dark: id });
    page.store.chooseMode("dark");
    const studio = storeHost(page.store);
    const draft = studio.current(true);
    const change = studio.refine({ ...draft, dark: { ...draft.dark, accent: ACCENT } });
    if ("refused" in change) throw new Error(change.refused);
    expect(page.store.get()).toMatchObject({ light: id, dark: id });
  });

  /** Coast, a theme of this person's, and the page's Save of it as the theme panel presses it. */
  function coast(chosen: { mode: Mode | "system"; light: string; dark: string }) {
    const { here, page } = extended();
    const { light, dark } = gallery("sundown");
    const mine = page.store.saveTheme({ id: "", name: "Coast", light, dark });
    if ("refused" in mine) throw new Error(mine.refused);
    const { theme } = mine;
    for (const side of ["light", "dark"] as const)
      page.store.chooseTheme(chosen[side] === "coast" ? theme.id : chosen[side], side);
    page.store.chooseMode(chosen.mode);
    const { light: inLight, dark: inDark } = page.store.get();
    const used = { light: inLight === theme.id, dark: inDark === theme.id };
    const same = page.store.savedVersion(theme, false);
    return {
      ...{ here, page, theme },
      /** The same Save, after what another window did meanwhile. */
      save(how: "changed" | "removed" | null, show: Mode = page.store.shownMode()) {
        const other = here.window().store;
        if (how === "changed") other.saveEdit(theme, { ...theme, name: "Shore" }, show, null, used);
        if (how === "removed") other.deleteTheme(theme.id);
        page.sync();
        expect(same(true)).toBe(how === null);
        const draft = { ...theme, dark: { ...theme.dark, accent: ACCENT } };
        const kept = page.store.saveEdit(theme, draft, show, how, used);
        if ("refused" in kept) throw new Error(kept.refused);
        expect(kept.theme.id === theme.id).toBe(how === null);
        return kept.theme.id;
      },
    };
  }
  for (const how of [null, "changed", "removed"] as const) {
    const what = how ? `a copy of a theme ${how} in another window` : "a theme saved in the panel";
    for (const side of ["dark", "light"] as const) {
      const other = side === "dark" ? "light" : "dark";
      it(`#6920: ${what} in ${side} leaves Ocean chosen for ${other}, also after reopening`, () => {
        const at = coast({ mode: side, light: "coast", dark: "coast", [other]: "ocean" });
        const id = at.save(how);
        const chosen = { mode: side, [side]: id, [other]: "ocean" };
        expect(at.page.store.get()).toMatchObject(chosen);
        const reopened = at.here.window().store;
        expect(reopened.get()).toMatchObject(chosen);
        reopened.chooseMode(other);
        expect(reopened.shownTheme().id).toBe("ocean");
      });
    }

    for (const side of ["dark", "light"] as const) {
      const other = side === "dark" ? "light" : "dark";
      it(`#6920: ${what} in ${side} while both appearances use Ocean leaves Ocean in ${other}`, () => {
        const at = coast({ mode: side, light: "ocean", dark: "ocean" });
        const id = at.save(how);
        expect(at.here.window().store.get()).toMatchObject({
          ...{ mode: side, [side]: id, [other]: "ocean" },
        });
      });

      it(`#6920: ${what} in ${side} that only ${other} used is used for both, and nothing stays on what it was`, () => {
        const at = coast({ mode: side, light: "ocean", dark: "ocean", [other]: "coast" });
        const id = at.save(how);
        expect(at.here.window().store.get()).toMatchObject({ light: id, dark: id });
      });
    }

    it(`#6920: ${what} on System replaces only the theme the system shows`, () => {
      const at = coast({ mode: "system", light: "ocean", dark: "coast" });
      const dark = at.save(how);
      expect(at.here.window().store.get()).toMatchObject({ mode: "system", light: "ocean", dark });
    });

    it(`#6920: ${what} and used for both appearances stays used for both`, () => {
      const at = coast({ mode: "dark", light: "coast", dark: "coast" });
      const id = at.save(how);
      expect(at.here.window().store.get()).toMatchObject({ light: id, dark: id });
    });

    it(`#6920: ${what} while the panel shows its Light colors still replaces the theme in use for Dark`, () => {
      const at = coast({ mode: "dark", light: "ocean", dark: "coast" });
      const dark = at.save(how, "light");
      expect(at.here.window().store.get()).toMatchObject({ mode: "dark", light: "ocean", dark });
    });
  }

  it("#6920: the standard theme chosen for Light stays when the one for Dark was removed, which puts it there too", () => {
    const at = coast({ mode: "dark", light: DEFAULT_THEME_ID, dark: "coast" });
    const dark = at.save("removed");
    expect(at.here.window().store.get()).toMatchObject({ light: DEFAULT_THEME_ID, dark });
  });

  it("#6615: a copy saved while the editor shows its Light colors still replaces the theme in use for Dark", () => {
    const { here, page } = extended();
    page.store.chooseTheme("ocean", "light");
    page.store.chooseTheme("sundown", "dark");
    const { light, dark } = gallery("sundown");
    const draft = { id: "", name: "Coast", light: { ...light, accent: ACCENT }, dark };
    const kept = page.store.saveCopy(gallery("sundown"), draft, "light");
    if ("refused" in kept) throw new Error(kept.refused);
    expect(here.window().store.get()).toMatchObject({
      mode: "dark",
      light: "ocean",
      dark: kept.theme.id,
    });
  });

  it("#3585: two copies of Ocean in different colours have the same details, each in its own colours", () => {
    const { page } = extended();
    const pink = customized("ocean", { page, accent: ACCENT });
    const green = customized("ocean", { page, accent: "#2fa36b" });
    expect(seeds(pink)).toEqual(seeds(green));
    expect(pictures(pink)).not.toEqual(pictures(green));
    // A rename-only copy and a Duplicate still draw the original's own painting.
    expect(pictures(customized("ocean", { page }))).toEqual(pictures(gallery("ocean")));
    expect(pictures(duplicated("ocean").copy)).toEqual(pictures(gallery("ocean")));
  });

  it("#3585: Adjust's copy keeps the original's details, and a later colour edit moves none of them", () => {
    const { here, page, copy } = oceanCopy();
    expect(records(here)[0]).toMatchObject({ seed: idSeed("ocean") });
    const edited = page.store.saveTheme(
      { ...copy, dark: { ...copy.dark, accent: ACCENT }, light: { ...copy.light, accent: ACCENT } },
      "dark",
    );
    if ("refused" in edited) throw new Error(edited.refused);
    expect(edited.theme.id).toBe(copy.id);
    expect(seeds(edited.theme)).toEqual(seeds(gallery("ocean")));
    expect(pictures(edited.theme)).not.toEqual(pictures(gallery("ocean")));
  });

  it("#3585: an edited copy made before keeps its own details, reads and writes as it did", () => {
    const here = device();
    const first = here.window();
    first.store.chooseExtended(true);
    const ocean = gallery("ocean");
    // As Customize a copy kept one with a new accent before: subject, look and snow, no seed.
    const before = first.store.saveTheme({
      id: "",
      name: "Ocean copy",
      light: { ...ocean.light, accent: ACCENT },
      dark: { ...ocean.dark, accent: ACCENT },
      scene: "alpine",
      look: DEFAULT_LOOK,
      alive: ocean.alive!,
    });
    if ("refused" in before) throw new Error(before.refused);
    const id = before.theme.id;
    expect(Object.keys(records(here)[0]!)).not.toContain("seed");
    expect(seeds(before.theme)).toEqual([idSeed(id), idSeed(id)]);
    const { store } = here.window();
    store.chooseTheme(id);
    expect(store.shownTheme()).toEqual(before.theme);
    store.saveTheme({ ...store.shownTheme(), name: "Fjord" });
    expect(Object.keys(records(here)[0]!)).not.toContain("seed");
    expect(seeds(store.shownTheme())).toEqual([idSeed(id), idSeed(id)]);
    // Its Duplicate draws what it draws, never its own new id's details.
    const copy = store.duplicateTheme(id);
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(records(here)[0]).toMatchObject({ seed: idSeed(id) });
    expect(pictures(copy)).toEqual(pictures(store.get().saved.find((each) => each.id === id)!));
  });

  it("#3585: a Duplicate of a rename-only copy made before draws what the original draws today", () => {
    const here = device();
    const { store } = here.window();
    store.chooseExtended(true);
    const ocean = gallery("ocean");
    // A rename-only copy as kept before: Ocean's colours, subject, look and snow, no seed.
    const before = store.saveTheme({
      id: "",
      name: "My Ocean",
      light: ocean.light,
      dark: ocean.dark,
      scene: "alpine",
      look: DEFAULT_LOOK,
      alive: ocean.alive!,
    });
    if ("refused" in before) throw new Error(before.refused);
    expect(Object.keys(records(here)[0]!)).not.toContain("seed");
    const today = pictures(before.theme);
    expect(today).toEqual(pictures(ocean));
    const copy = store.duplicateTheme(before.theme.id);
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(records(here)[0]).toMatchObject({ seed: idSeed("ocean") });
    expect(pictures(copy)).toEqual(today);
  });

  for (const [kind, settings] of [
    ["look", { look: DEFAULT_LOOK }],
    ["layout", { layout: DEFAULT_LAYOUT }],
    ["Studio mark", { designed: true }],
  ] as const)
    it(`#3585: Duplicate and a conflict copy keep a picture inferred from a ${kind}`, () => {
      const { here, page } = extended();
      const { light, dark } = gallery("iris");
      // Same colours as Iris, but its own picture, with the subject taken from the name.
      const original = page.store.saveTheme({ id: "", name: "Midnight", light, dark, ...settings });
      if ("refused" in original) throw new Error(original.refused);
      const theme = original.theme;
      expect(theme.scene).toBeUndefined();
      expect(hasScene(theme)).toBe(true);
      const copy = page.store.duplicateTheme(theme.id);
      if (!copy || "refused" in copy) throw new Error("not copied");
      expect(hasScene(copy)).toBe(true);
      expect(pictures(copy)).toEqual(pictures(theme));
      const conflict = page.store.saveTheme(page.store.conflictCopy(theme, theme, "Forest"));
      if ("refused" in conflict) throw new Error(conflict.refused);
      expect(pictures(conflict.theme)).toEqual(pictures(theme));
      expect(pictures(here.window().store.shownTheme())).toEqual(pictures(theme));
    });

  it("#3585: a window keeping its edit beside another window's keeps the picture it drew", () => {
    const { here, page } = extended();
    const other = here.window();
    const original = studioDesign(page);
    other.deliver();
    here.fail(() => "throw");
    const mine = other.store.saveTheme({ ...original, dark: { ...original.dark, accent: ACCENT } });
    if ("refused" in mine) throw new Error(mine.refused);
    expect(mine.kept).toBe(false);
    here.fail(null);
    page.store.saveTheme({ ...original, name: "Renamed" });
    other.deliver();
    const copy = other.store.shownTheme();
    expect(copy.id).not.toBe(original.id);
    expect(pictures(copy)).toEqual(pictures(mine.theme));
    other.store.chooseBubbles("neutral");
    expect(pictures(here.window().store.shownTheme())).toEqual(pictures(mine.theme));
  });

  it("#3585: Studio keeps a gallery picture's details when changing its colours or framing", () => {
    const { page } = extended();
    const studio = storeHost(page.store);
    for (const settings of [{}, { layout: DEFAULT_LAYOUT }]) {
      page.store.chooseTheme("ocean");
      const draft = studio.current(true);
      const copy = studio.refine({
        ...draft,
        dark: { ...draft.dark, accent: ACCENT },
        ...settings,
      });
      expect(copy).toMatchObject({ copied: true });
      expect(seeds(page.store.shownTheme())).toEqual(seeds(gallery("ocean")));
    }
    page.store.chooseTheme("ocean");
    expect(studio.refine({ ...studio.current(true), scene: "aurora" })).toMatchObject({
      copied: true,
    });
    expect(page.store.shownTheme()).not.toHaveProperty("seed");
  });

  it("#3585: a Duplicate of a Studio design draws exactly the design's picture", () => {
    const { here, page } = extended();
    const design = studioDesign(page);
    expect(Object.keys(records(here)[0]!)).not.toContain("seed");
    const copy = page.store.duplicateTheme(design.id);
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(copy.id).not.toBe(design.id);
    expect(records(here)[0]).toMatchObject({ seed: idSeed(design.id), scene: "aurora" });
    expect(pictures(copy)).toEqual(pictures(design));
    // And a Duplicate of that Duplicate, with the same details again.
    const again = page.store.duplicateTheme(copy.id);
    if (!again || "refused" in again) throw new Error("not copied");
    expect(pictures(again)).toEqual(pictures(design));
  });

  it("#3585: the panel's copy of a Studio design changed in another window while it was edited draws exactly the design's picture", () => {
    const here = device();
    const page = here.window();
    page.store.chooseExtended(true);
    const design = studioDesign(page);
    expect(Object.keys(records(here)[0]!)).not.toContain("seed");
    // The panel opens on the design; another window changes it before Save.
    const other = here.window();
    const changed = other.store.saveTheme(
      { ...design, name: "Polar night B", dark: { ...design.dark, canvas: "#302018" } },
      "dark",
    );
    if ("refused" in changed) throw new Error(changed.refused);
    page.sync();
    // Its draft, as the panel keeps one for a saved theme: the design's id, name and colours.
    const draft = { id: design.id, name: design.name, light: design.light, dark: design.dark };
    const kept = page.store.saveTheme(page.store.conflictCopy(design, draft, design.name), "dark");
    if ("refused" in kept) throw new Error(kept.refused);
    expect(kept.theme.name).toBe("Polar night copy");
    expect(kept.theme.id).not.toBe(design.id);
    expect(records(here)[0]).toMatchObject({ seed: idSeed(design.id), scene: "aurora" });
    expect(pictures(kept.theme)).toEqual(pictures(design));
    // The other window's change is kept as it made it.
    expect(page.store.get().saved.find((each) => each.id === design.id)).toMatchObject({
      name: "Polar night B",
    });
    // New colours in the draft: the design's details, in them.
    const accent = { ...draft, dark: { ...design.dark, accent: ACCENT } };
    const recoloured = page.store.saveTheme(page.store.conflictCopy(design, accent, design.name));
    if ("refused" in recoloured) throw new Error(recoloured.refused);
    expect(seeds(recoloured.theme)).toEqual(seeds(design));
    expect(pictures(recoloured.theme)).not.toEqual(pictures(design));
  });

  it("#3585: a Duplicate of an imported theme, and of a picture or drawing, keeps what the original draws", () => {
    const { copy: ocean } = oceanCopy();
    const { there, page } = elsewhere();
    // A file made before this change: no seed, its colours Ocean's, so it draws Ocean's painting.
    const { seed: _seed, ...file } = JSON.parse(themeFileText(ocean, "dark")) as Record<
      string,
      unknown
    >;
    const imported = page.store.importTheme(JSON.stringify(file));
    if (!imported.ok) throw new Error(imported.line);
    const copy = page.store.duplicateTheme(imported.theme.id);
    if (!copy || "refused" in copy) throw new Error("not copied");
    expect(pictures(copy)).toEqual(pictures(imported.theme));
    expect(pictures(copy)).toEqual(pictures(gallery("ocean")));
    // A drawing has no seed to keep.
    const drawn = page.store.saveTheme({ ...gallery("iris"), id: "", name: "Drawn", art: ART });
    if ("refused" in drawn) throw new Error(drawn.refused);
    const drawnCopy = page.store.duplicateTheme(drawn.theme.id);
    if (!drawnCopy || "refused" in drawnCopy) throw new Error("not copied");
    expect(records(there)[0]).not.toHaveProperty("seed");
    expect(drawnCopy.art).toEqual(ART);
  });

  it("#3585: a new subject or a drawing from Studio drops the kept seed, and Undo puts it back", () => {
    const here = device();
    const { store } = here.window();
    const studio = storeHost(store);
    store.chooseExtended(true);
    store.chooseMode("dark");
    const copy = customized("ocean", { page: { ...here.window(), store }, accent: ACCENT });
    expect(store.shownTheme().id).toBe(copy.id);
    const seed = idSeed("ocean");
    expect(records(here)[0]).toMatchObject({ seed });
    // Its colours refined: kept.
    const draft = studio.current(true);
    expect(studio.refine({ ...draft, dark: { ...draft.dark, accent: "#3a7bd5" } })).toMatchObject({
      copied: false,
    });
    expect(records(here)[0]).toMatchObject({ seed });
    // A new subject: details of its own.
    const moved = studio.refine({ ...studio.current(true), scene: "aurora" });
    expect(moved).toMatchObject({ copied: false });
    expect(records(here)[0]).toMatchObject({ scene: "aurora" });
    expect(records(here)[0]).not.toHaveProperty("seed");
    expect(seeds(store.shownTheme())).toEqual([idSeed(copy.id), idSeed(copy.id)]);
    if ("refused" in moved || !moved.undo) throw new Error("no undo");
    expect(moved.undo()).toBeUndefined();
    expect(records(here)[0]).toMatchObject({ scene: "alpine", seed });
    // A drawing replaces the scene's details too.
    const drawn = studio.refine({ ...studio.current(true), art: fullDesign.art });
    expect(drawn).toMatchObject({ copied: false });
    expect(records(here)[0]).toHaveProperty("art");
    expect(records(here)[0]).not.toHaveProperty("seed");
  });

  it("#3585: a seed that isn't a whole 32-bit number, or has no drawn scene, is dropped on read and refused on write", () => {
    const base = { scene: "alpine" };
    expect(themeSettings({ ...base, seed: 0 }, "read")).toEqual({ ...base, seed: 0 });
    expect(themeSettings({ ...base, seed: 0xffffffff }, "write")).toEqual({
      ...base,
      seed: 0xffffffff,
    });
    for (const seed of [-1, 1.5, 2 ** 32, Number.NaN, "12", null, {}]) {
      expect(themeSettings({ ...base, seed }, "read"), String(seed)).toEqual(base);
      expect(() => themeSettings({ ...base, seed }, "write"), String(seed)).toThrow(
        "Invalid theme seed",
      );
    }
    // Only with a drawn scene: left out without one, refused beside a picture or a drawing.
    expect(themeSettings({ seed: 5 }, "read")).toEqual({});
    expect(themeSettings({ seed: 5 }, "write")).toEqual({});
    expect(themeSettings({ ...base, art: fullDesign.art, seed: 5 }, "read")).not.toHaveProperty(
      "seed",
    );
    expect(() => themeSettings({ ...base, wallpaper: "a".repeat(64), seed: 5 }, "write")).toThrow(
      "Invalid theme seed",
    );
    // A record with a bad one reads as the theme without it, drawn as before.
    const { here, page } = extended();
    const copy = customized("ocean", { page, accent: ACCENT });
    const [record] = records(here);
    const [read] = readSavedThemes(JSON.stringify([{ ...record, seed: -4 }]));
    expect(read).toMatchObject({ id: copy.id, scene: "alpine", alive: { dark: snow } });
    expect(read).not.toHaveProperty("seed");
    expect(seeds(read!)).toEqual([idSeed(copy.id), idSeed(copy.id)]);
  });

  it("#3585: a copy's file carries its seed: imported, it draws the same details in its colours", () => {
    const { page } = extended();
    const copy = customized("ocean", { page, accent: ACCENT });
    const text = themeFileText(copy, "dark");
    expect(JSON.parse(text)).toMatchObject({ scene: "alpine", seed: idSeed("ocean") });
    const { there, page: other } = elsewhere();
    const imported = other.store.importTheme(text);
    expect(imported).toMatchObject({ ok: true, line: "Imported Ocean copy." });
    if (!imported.ok) throw new Error(imported.line);
    expect(imported.theme.id).not.toBe(copy.id);
    expect(records(there)[0]).toMatchObject({ seed: idSeed("ocean") });
    expect(pictures(imported.theme)).toEqual(pictures(copy));
    expect(themeFileText(imported.theme, "dark")).toBe(text);
    // With a picture of its own, the file's seed is left out with its weather.
    const picture = { wallpaper: "a".repeat(64), wallpaperContrast: "original" } as const;
    expect(other.store.importTheme(text, picture)).toMatchObject({ ok: true });
    expect(records(there)[0]).toMatchObject(picture);
    expect(records(there)[0]).not.toHaveProperty("seed");
  });

  it("#3585: Delete and Undo, another window, a reload and an older app's rewrite keep the seed", () => {
    const { here, page } = extended();
    const second = here.window();
    const copy = customized("ocean", { page, accent: ACCENT });
    const written = here.storage.get("saved-themes");
    second.deliver();
    expect(second.store.shownTheme()).toEqual({ ...copy, saved: true });
    expect(seeds(second.store.shownTheme())).toEqual(seeds(gallery("ocean")));
    const removed = page.store.deleteTheme(copy.id)!;
    expect(page.store.restoreTheme(removed)).toBe(true);
    expect(here.storage.get("saved-themes")).toBe(written);
    expect(seeds(here.window().store.shownTheme())).toEqual(seeds(gallery("ocean")));
    // As v0.2.58 to v0.2.73 rewrite the list: names and colours alone. The backup brings it back.
    const [{ id, name, light, dark }] = records(here) as [Record<string, unknown>];
    here.storage.set("saved-themes", JSON.stringify([{ id, name, light, dark }]));
    const reloaded = here.window().store.shownTheme();
    expect(reloaded).toMatchObject({ id: copy.id, seed: idSeed("ocean") });
    expect(pictures(reloaded)).toEqual(pictures(copy));
  });
});

describe("Adjust theme", () => {
  const look = { ...DEFAULT_LOOK, font: "mono", shape: "angular", depth: "quiet" } as const;
  it("previews on this window alone, then restores every choice without a write", () => {
    const { page, here } = withPictured();
    const other = here.window();
    const before = new Map(here.storage);
    const { store } = page;
    const revision = store.themeRevision();
    store.previewLook(look, revision);
    expect(page.dataset.lookFont).toBe("mono");
    expect(page.dataset.lookShape).toBe("angular");
    expect(page.dataset.lookDepth).toBe("quiet");
    // The other window keeps the theme's own look: the default, with no look saved.
    expect(other.dataset.lookFont).toBe(DEFAULT_LOOK.font);
    expect(store.shownTheme().look).toBeUndefined();
    expect(store.picks()).toEqual([]);
    store.previewLook(null);
    expect(page.dataset.lookFont).toBe(DEFAULT_LOOK.font);
    expect(here.storage).toEqual(before);
    expect(store.themeRevision()).toBe(revision);
  });
  it("copies a gallery theme with its scene for the appearance in use and undoes just that copy", () => {
    const here = device();
    const { store, dataset } = here.window();
    store.chooseExtended(true);
    store.chooseTheme("iris", "light");
    store.chooseMode("dark");
    const before = store.get();
    expect(store.adjustTheme(look, store.themeRevision())).toMatchObject({ kept: true });
    const copy = store.shownTheme();
    expect(copy).toMatchObject({ saved: true, name: "Clawtrate copy", scene: "harbor", look });
    expect(store.get().light).toBe("iris");
    expect(store.get().dark).toBe(copy.id);
    expect(here.window().store.shownTheme()).toEqual(copy);
    expect(dataset.lookFont).toBe("mono");
    expect(store.undoes()).toBe("new theme");
    expect(store.undoPick()).toBe(true);
    expect(here.window().store.get()).toEqual(before);
    expect(store.undoes()).toBe("appearance change");
  });
  it("edits a saved theme in place and Undo removes the first look from both records", () => {
    const { page, here, harbour } = withPictured();
    const { store } = page;
    const settings = here.storage.get("theme-settings");
    expect(store.adjustTheme(look, store.themeRevision())).toMatchObject({ kept: true });
    expect(store.get().saved).toEqual([{ ...harbour, look }]);
    expect(store.undoes()).toBe("theme edit");
    expect(here.window().store.shownTheme().look).toEqual(look);
    const next = { ...look, font: "editorial" } as const;
    store.adjustTheme(next, store.themeRevision());
    store.undoPick();
    expect(here.window().store.shownTheme().look).toEqual(look);
    store.undoPick();
    expect(here.window().store.shownTheme()).toEqual(harbour);
    // Only the theme's own scene is left: no look in either record.
    expect(here.storage.get("theme-settings")).toBe(settings);
    expect(here.storage.get("saved-themes")).not.toContain('"look"');
  });
  for (const copy of [false, true]) {
    it(`keeps Undo for an adjusted ${copy ? "copy" : "edit"} when another window adds to the gallery`, () => {
      const { page, here, harbour } = withPictured();
      const { store } = page;
      if (copy) store.chooseTheme("iris");
      const original = store.shownTheme();
      store.adjustTheme(look, store.themeRevision());
      const adjusted = store.shownTheme();
      const pick = store.picks().at(-1)!;
      const other = here.window();
      other.store.saveTheme({ ...harbour, id: "", name: "Dusk" }, "gallery", "studio");
      page.deliver();
      expect(store.undoPick()).toBe(true);
      const reopened = here.window().store;
      expect(reopened.shownTheme()).toEqual(original);
      expect(reopened.get().saved.map((entry) => entry.name)).toEqual(["Dusk", "Harbour"]);
      other.deliver();
      other.store.saveTheme({ ...harbour, id: "", name: "Day" }, "gallery", "studio");
      page.deliver();
      expect(store.restorePick(pick)).toBe(true);
      expect(here.window().store.shownTheme()).toEqual(adjusted);
      expect(store.get().saved.map((entry) => entry.name)).toContain("Day");
    });
  }
  it("does not overwrite a change from a second window, even before its event", () => {
    const { page, here } = withPictured();
    const other = here.window();
    const revision = page.store.themeRevision();
    page.store.previewLook(look, revision);
    other.store.chooseTheme("ocean");
    page.sync();
    expect(page.store.adjustTheme(look, revision)).toEqual({ refused: SELECTION_CHANGED });
    expect(page.dataset.lookFont).toBe(DEFAULT_LOOK.font);
    expect(page.store.shownTheme().id).toBe("ocean");
    expect(here.window().store.shownTheme().id).toBe("ocean");
  });
  it("keeps a later edit in another window when Undo races its storage event", () => {
    const { page, here } = withPictured();
    page.store.adjustTheme(look, page.store.themeRevision());
    const other = here.window();
    other.store.adjustTheme({ ...look, font: "sans" }, other.store.themeRevision());
    page.sync();
    page.store.undoPick();
    expect(here.window().store.shownTheme().look?.font).toBe("sans");
  });
  it("reports a temporary adjustment and can undo it when writes are blocked", () => {
    const { page, here, harbour } = withPictured();
    here.fail((key) => (key === "saved-themes" ? "throw" : undefined));
    expect(page.store.adjustTheme(look, page.store.themeRevision())).toMatchObject({ kept: false });
    expect(page.store.shownTheme().look).toEqual(look);
    expect(here.window().store.shownTheme()).toEqual(harbour);
    page.store.undoPick();
    expect(page.store.shownTheme()).toEqual(harbour);
  });
  it("keeps a failed adjustment out of both modes and leaves Undo intact", () => {
    const { page, here, harbour } = withPictured();
    const before = new Map(here.storage);
    page.host.checkScene = (_, mode) => (mode === "dark" ? "bad draw" : undefined);
    expect(page.store.adjustTheme(look, page.store.themeRevision())).toEqual({
      refused: "bad draw",
    });
    expect(page.store.shownTheme()).toEqual(harbour);
    expect(here.storage).toEqual(before);
    expect(page.store.picks()).toEqual([]);
  });
});

describe("Scene framing", () => {
  const layout = {
    ...DEFAULT_LAYOUT,
    frame: "left",
    shot: "wide",
    emblem: "leaf",
    trim: "etched",
    leftFocus: 30,
  } as const;
  it("previews a layout on this window alone and clears it without a write", () => {
    const { page, here } = withPictured();
    const other = here.window();
    const before = new Map(here.storage);
    const revision = page.store.themeRevision();
    page.store.previewLook(DEFAULT_LOOK, revision, layout);
    expect(page.dataset).toMatchObject({
      sceneFrame: "left",
      sceneShot: "wide",
      sceneEmblem: "leaf",
      sceneTrim: "etched",
    });
    expect(page.style.get("--scene-left")).toBe("30%");
    expect(page.style.get("--scene-emblem")).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(other.dataset.sceneFrame).toBeUndefined();
    page.store.previewLook(null);
    expect(page.dataset.sceneFrame).toBeUndefined();
    expect(page.style.has("--scene-left")).toBe(false);
    expect(page.style.has("--scene-emblem")).toBe(false);
    expect(here.storage).toEqual(before);
    expect(page.store.picks()).toEqual([]);
  });
  it("a draft without a layout keeps the theme plain", () => {
    const { page } = withPictured();
    page.store.previewLook(DEFAULT_LOOK, page.store.themeRevision(), undefined);
    expect(page.dataset.lookFont).toBe(DEFAULT_LOOK.font);
    expect(page.dataset.sceneFrame).toBeUndefined();
  });
  it("saves the layout with the theme, follows it in another window and Undo takes it away", () => {
    const { page, here, harbour } = withPictured();
    const { store } = page;
    expect(store.adjustTheme(DEFAULT_LOOK, store.themeRevision(), undefined, layout)).toMatchObject(
      { kept: true },
    );
    expect(store.shownTheme()).toEqual({ ...harbour, look: DEFAULT_LOOK, layout });
    const other = here.window();
    expect(other.dataset.sceneFrame).toBe("left");
    expect(other.dataset.sceneTrim).toBe("etched");
    expect(store.undoes()).toBe("theme edit");
    store.undoPick();
    expect(page.dataset.sceneFrame).toBeUndefined();
    expect(here.window().store.shownTheme()).toEqual(harbour);
  });
  it("a gallery copy keeps its scene and layout; Colors only and Extended again take the marks off and back", () => {
    const here = device();
    const { store, dataset, style } = here.window();
    // The built-in theme starts in Colors only; Adjust works once Extended is on.
    store.chooseExtended(true);
    store.adjustTheme(DEFAULT_LOOK, store.themeRevision(), undefined, layout);
    expect(store.shownTheme()).toMatchObject({ name: "Clawtrate copy", scene: "harbor", layout });
    store.chooseExtended(false);
    expect(dataset.sceneFrame).toBeUndefined();
    expect(style.has("--scene-left-wide")).toBe(false);
    store.chooseExtended(true);
    expect(dataset.sceneFrame).toBe("left");
    expect(style.get("--scene-left-wide")).toBe("9%");
  });
  it("a saved theme with its own scene shows no layout marks until a layout is saved with it", () => {
    const { page } = withPictured();
    expect(page.dataset.lookFont).toBe(DEFAULT_LOOK.font);
    expect(page.dataset.sceneFrame).toBeUndefined();
    page.store.adjustTheme(DEFAULT_LOOK, page.store.themeRevision(), undefined, layout);
    expect(page.dataset.sceneFrame).toBe("left");
  });
});

describe("#3557: a theme with no picture of its own", () => {
  const claude: ClawtrateState = {
    ...initialState,
    accounts: {
      ...initialAccountsState,
      status: "ready",
      models: [
        {
          provider: "claude",
          id: "sonnet",
          name: "Sonnet",
          available: true,
          levels: [],
          defaultLevel: null,
        },
      ] as ClawtrateState["accounts"]["models"],
    },
  };
  /** Settings › Appearance's Studio card over `store`, as markup. */
  const card = (store: AppearanceStore) => {
    const bridge = Object.assign(heldBridge().bridge, {
      getState: () => claude,
      subscribe: () => () => {},
    });
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(DesignerCard, {
          host: storeHost(store),
          listed: { subscriptions: ["claude"] },
        }),
      }),
    );
  };
  const adjustOffered = (html: string) => html.includes('class="td-adjust"');
  /** The top of the page: a picture, or the still light in the theme's own colours. */
  const top = (html: string) =>
    html.includes('class="td-still"') ? "colours" : html.includes("ap-print") ? "picture" : "none";
  const reads = (html: string) => /id="td-extended-help">([^<]*)</.exec(html)?.[1];
  const gallery = (id: string) => THEMES.find((theme) => theme.id === id)!;
  /** A copy with the gallery theme's colours alone, as Customize a copy saves it. */
  const coloursCopy = (store: AppearanceStore, id: string) => {
    const { name, light, dark } = gallery(id);
    const kept = store.saveTheme({ id: "", name: store.uniqueName(`${name} copy`), light, dark });
    if ("refused" in kept) throw new Error(kept.refused);
    return kept.theme;
  };
  /** Each colors-only copy b193 names: Clawtrate's Duplicate, and copies of Ocean and Graphite. */
  const copies: [string, (store: AppearanceStore) => Theme][] = [
    [
      "Clawtrate's Duplicate",
      (store) => {
        const copy = store.duplicateTheme("clawtrate");
        if (!copy || "refused" in copy) throw new Error("not copied");
        return copy;
      },
    ],
    ["a copy of Ocean", (store) => coloursCopy(store, "ocean")],
    // Graphite has no light or weather of its own.
    ["a copy of Graphite", (store) => coloursCopy(store, "graphite")],
  ];

  for (const [what, make] of copies)
    it(`#3557: ${what} reads Colors only with the switch never touched, its page top in its colours, and offers no Adjust`, () => {
      const here = device();
      const { store, dataset } = here.window();
      const copy = make(store);
      expect(store.shownTheme().id).toBe(copy.id);
      expect(hasScene(copy) || !!copy.wallpaper).toBe(false);
      expect(here.storage.has("extended")).toBe(false);
      expect(store.get().extended).toBe(false);
      expect(storeHost(store).extended?.()).toBe(false);
      expect(dataset.lookFont).toBeUndefined();
      const html = card(store);
      expect(reads(html)).toBe("Colors only");
      expect(html).toContain('aria-checked="false"');
      expect(adjustOffered(html)).toBe(false);
      expect(top(html)).toBe("colours");
      // So does a second window, and the window opened again.
      expect(here.window().store.get().extended).toBe(false);
    });

  const kinds = [
    ["a colors-only copy", (store: AppearanceStore) => coloursCopy(store, "ocean")],
    ["Clawtrate", (store: AppearanceStore) => (store.chooseTheme("clawtrate"), store.shownTheme())],
    ["Ocean", (store: AppearanceStore) => (store.chooseTheme("ocean"), store.shownTheme())],
  ] as const;
  const expected = {
    untouched: { "a colors-only copy": false, Clawtrate: false, Ocean: true },
    on: { "a colors-only copy": true, Clawtrate: true, Ocean: true },
    off: { "a colors-only copy": false, Clawtrate: false, Ocean: false },
  } as const;
  for (const choice of ["untouched", "on", "off"] as const)
    it(`#3557: with the switch ${choice === "untouched" ? "never touched" : `set ${choice}`}, a colors-only copy, Clawtrate and Ocean read as they should, here and in a second window`, () => {
      const here = device(choice === "untouched" ? {} : { extended: choice });
      const { store } = here.window();
      for (const [name, use] of kinds) {
        const theme = use(store);
        const html = card(store);
        const on = expected[choice][name];
        expect({ name, on: store.get().extended }).toEqual({ name, on });
        expect({ name, reads: reads(html) }).toEqual({
          name,
          reads: on ? "Wallpaper, chat and sidebars" : "Colors only",
        });
        // Adjust only while on, and only for a theme with a picture of its own.
        expect({ name, adjust: adjustOffered(html) }).toEqual({
          name,
          adjust: on && name !== "a colors-only copy",
        });
        expect({ name, top: top(html) }).toEqual({
          name,
          top: name === "a colors-only copy" ? "colours" : "picture",
        });
        const other = here.window();
        expect(other.store.shownTheme().id).toBe(theme.id);
        expect({ name, other: other.store.get().extended }).toEqual({ name, other: on });
      }
      expect(here.storage.get("extended")).toBe(choice === "untouched" ? undefined : choice);
    });

  it("#3557: turning Extended on for a colors-only copy is not blocked, leaves the chat plain, is kept and followed by a second window", () => {
    const here = device();
    const page = here.window();
    const other = here.window();
    const copy = coloursCopy(page.store, "ocean");
    other.deliver();
    expect(other.store.shownTheme().id).toBe(copy.id);
    // The app's own readable-text check: a theme with no scene has nothing for it to refuse.
    const checkScene = vi.fn(readableScene);
    page.host.checkScene = checkScene;
    expect(page.store.chooseExtended(true)).toBeUndefined();
    expect(checkScene.mock.results.map((result) => result.value)).toEqual([undefined, undefined]);
    expect(page.store.get().extended).toBe(true);
    expect(here.storage.get("extended")).toBe("on");
    // There is still no picture: no look marks and no light or weather on the page.
    expect(page.dataset.lookFont).toBeUndefined();
    expect(page.dataset.sceneAlive).toBeUndefined();
    const html = card(page.store);
    expect(reads(html)).toBe("Wallpaper, chat and sidebars");
    expect(adjustOffered(html)).toBe(false);
    expect(top(html)).toBe("colours");
    other.deliver();
    expect(other.store.get().extended).toBe(true);
    expect(here.window().store.get().extended).toBe(true);
  });

  it("#3557: switching between a pictured theme and a colors-only one follows the theme while the switch is untouched, and keeps a choice once made", () => {
    const here = device();
    const { store } = here.window();
    const copy = coloursCopy(store, "ocean");
    const follows: boolean[] = [];
    for (const id of ["ocean", copy.id, "ocean", copy.id]) {
      store.chooseTheme(id);
      follows.push(store.get().extended);
    }
    expect(follows).toEqual([true, false, true, false]);
    expect(here.storage.has("extended")).toBe(false);
    for (const choice of [true, false]) {
      store.chooseExtended(choice);
      const kept: boolean[] = [];
      for (const id of ["ocean", copy.id, "ocean"]) {
        store.chooseTheme(id);
        kept.push(store.get().extended);
      }
      expect(kept).toEqual([choice, choice, choice]);
      expect(here.storage.get("extended")).toBe(choice ? "on" : "off");
      expect(here.window().store.get().extended).toBe(choice);
    }
  });

  it("#3557: a copy that keeps its picture (Adjust's copy, Ocean's Duplicate) is unchanged", () => {
    const here = device();
    const { store } = here.window();
    const duplicate = store.duplicateTheme("ocean");
    if (!duplicate || "refused" in duplicate) throw new Error("not copied");
    expect(duplicate.scene).toBe("alpine");
    expect(store.get().extended).toBe(true);
    let html = card(store);
    expect([reads(html), adjustOffered(html), top(html)]).toEqual([
      "Wallpaper, chat and sidebars",
      true,
      "picture",
    ]);
    store.chooseTheme("iris");
    expect(store.adjustTheme(DEFAULT_LOOK, store.themeRevision())).toMatchObject({ kept: true });
    expect(store.shownTheme()).toMatchObject({ name: "Iris copy", look: DEFAULT_LOOK });
    expect(store.get().extended).toBe(true);
    html = card(store);
    expect([reads(html), adjustOffered(html), top(html)]).toEqual([
      "Wallpaper, chat and sidebars",
      true,
      "picture",
    ]);
  });

  for (const kept of ["a typeface", "a framing"] as const)
    it(`#3557: a saved colour theme that already got ${kept} in Adjust stays as it looks, Adjust included`, () => {
      // As main saved it: the theme's own colours with only a look, or a look and a layout.
      const { light, dark } = gallery("ocean");
      const record = {
        id: "",
        name: "Tidepool",
        light,
        dark,
        look: { ...DEFAULT_LOOK, font: "mono" as const },
        ...(kept === "a framing" ? { layout: { ...DEFAULT_LAYOUT, frame: "left" as const } } : {}),
      };
      const here = device();
      const { store, dataset } = here.window();
      const made = store.saveTheme(record);
      if ("refused" in made) throw new Error(made.refused);
      expect(store.get().extended).toBe(true);
      expect(dataset.lookFont).toBe("mono");
      if (kept === "a framing") expect(dataset.sceneFrame).toBe("left");
      // Its picture is still the one drawn from its name and colours.
      expect(hasScene(store.shownTheme())).toBe(true);
      expect(landscape(store.shownTheme(), "dark").scene).toBe("harbor");
      const html = card(store);
      expect([reads(html), adjustOffered(html), top(html)]).toEqual([
        "Wallpaper, chat and sidebars",
        true,
        "picture",
      ]);
      expect(here.window().store.get().extended).toBe(true);
    });

  describe("Studio follows the row", () => {
    /** Studio over a window's store, keeping each question that goes out. */
    function studio(store: AppearanceStore) {
      const sent: Extract<BridgeCommand, { type: "askAgent" }>[] = [];
      const invoke = async (command: BridgeCommand) => {
        if (command.type !== "askAgent") return undefined;
        sent.push(command);
        return { refused: "Stopped.", kind: "stopped" };
      };
      const session = createDesignerSession({ invoke: invoke as ClawtrateBridge["invoke"] });
      const host = storeHost(store);
      const ask = (words: string, artwork?: ArtworkChoice) => {
        session.type(words);
        return session.ask(host, {
          subscription: "codex",
          model: "gpt",
          ...(artwork && { artwork }),
        });
      };
      return { sent, session, host, ask };
    }
    const painter = { subscription: "codex", model: "gpt" };
    /** The artwork a remembered Yes asks for, decided as the card decides it. */
    const remembered = (host: ThemeDesignerHost) =>
      artworkChoice(
        painter,
        imagePlan({
          extended: host.extended?.() === true,
          available: true,
          model: "Codex gpt",
          preference: "yes",
          references: 0,
        }),
      );

    it("#3557: Refine on a colors-only copy asks for colours with the switch never touched, and for a full theme once Extended is on", async () => {
      const { store } = device().window();
      coloursCopy(store, "ocean");
      const { sent, session, host, ask } = studio(store);
      session.refine(host);
      await ask("warmer");
      expect(sent.at(-1)!.schema).toEqual(THEME_SCHEMA);
      store.chooseExtended(true);
      session.refine(host);
      await ask("warmer still");
      expect(sent.at(-1)!.schema).not.toEqual(THEME_SCHEMA);
      expect(sent.at(-1)!.schema).toMatchObject({
        properties: { scene: expect.anything(), style: expect.anything() },
      });
    });

    it("#3557: a remembered image Yes sends no image request behind Colors only, and does as before once the row is on", async () => {
      const { store } = device().window();
      coloursCopy(store, "ocean");
      const { sent, host, ask } = studio(store);
      expect(remembered(host)).toBeUndefined();
      await ask("a reef", remembered(host));
      expect(sent.at(-1)!.schema).toEqual(THEME_SCHEMA);
      // Even an artwork choice made earlier is refused while the row reads Colors only.
      const before = sent.length;
      await expect(ask("a reef", { ...painter, references: false })).resolves.toHaveProperty(
        "failure",
      );
      expect(sent.length).toBe(before);
      store.chooseExtended(true);
      expect(remembered(host)).toEqual({ ...painter, references: false });
      await ask("a reef at night", remembered(host));
      expect(sent.at(-1)!.schema).toEqual(artworkSchema("paint"));
    });
  });
});
