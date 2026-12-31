// How the window's page starts: what it asks the app for, and when it draws the interface. The page's
// own script runs here, with the second copy of unsent words (#6853) and the bridge as they are.
import { initialState } from "@clawtrate/core";
import { StrictMode, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";

const page = vi.hoisted(() => ({ drawn: [] as ReactElement[] }));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: (element: ReactElement) => void page.drawn.push(element) }),
}));
vi.mock("../../../packages/ui/src/TitleBar.tsx", () => ({ StartupTitleBar: () => null }));
vi.mock("../src/renderer/caption-color.ts", () => ({ keepCaptionColor() {} }));
vi.mock("../src/renderer/computer-keys.ts", () => ({ followComputerKeys() {} }));
vi.mock("../src/renderer/menu-shortcut.ts", () => ({ dispatchMenuShortcut() {} }));
vi.mock("@clawtrate/ui", async () => ({
  ...(await vi.importActual<object>("../../../packages/ui/src/copied-words.ts")),
  ...(await import("../../../packages/ui/src/draft-copy.ts")),
  ...(await vi.importActual<object>("../../../packages/ui/src/last-chat.ts")),
  App: () => null,
  appearanceStore: () => ({ onBackground() {} }),
  BridgeProvider: () => null,
  followStorageWrites() {},
  followUnsent() {},
  leaveUndoKeyToMenu() {},
  runUndoOnOffer: () => false,
  SendAskOffered: () => null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  page.drawn.length = 0;
});

const WORDS = "clawtrate.draft.engine:e1|t1";
const COPY = { id: "a", drafts: [[WORDS, "Water the beds"]] };
const HELLO = { info: { kind: "desktop", version: "test" }, state: initialState, origin: "test" };

/** A start of the page, with each answer of the app held until the test gives it. */
async function start(items: [string, string][] = []) {
  const kept = new Map(items);
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
  const copy = Promise.withResolvers<unknown>();
  const hello = Promise.withResolvers<unknown>();
  const asked: string[] = [];
  const draftsAre = vi.fn();
  const ask = (what: string, answer: Promise<unknown>) => () => {
    asked.push(what);
    return answer;
  };
  const api = {
    platform: "darwin",
    zoomFactor: () => 1,
    onMenuShortcut() {},
    onMenuUndo() {},
    onDifferentiateColor() {},
    onState() {},
    onStatePatch() {},
    onDraftCopyState() {},
    storageWritten() {},
    draftsAre,
    draftPlace: {
      take: ask("take", Promise.resolve(null)),
      save: ask("save", Promise.resolve(true)),
    },
    draftCopy: ask("copy", copy.promise),
    hello: ask("state", hello.promise),
    send: ask("send", Promise.resolve()),
  } as unknown as DesktopHostApi;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { clawtrateHost: api }));
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      getElementById: () => ({}),
      documentElement: { dataset: {}, style: { setProperty() {} }, toggleAttribute() {} },
    }),
  );
  // The renderer project checks the JSX entry point. Run it here with the page stubs above.
  await vi.importActual("../src/renderer/main.tsx");
  return { asked, copy, hello, draftsAre, kept };
}
/** All that follows from what was answered is through. */
const settled = () => new Promise((resolve) => setTimeout(resolve));
/** What was drawn, in order: the interface, or the page that says the app could not start. */
const drawn = () => page.drawn.map(({ type }) => (type === StrictMode ? "interface" : "failure"));

for (const first of ["copy", "state"])
  it(`#7268: a start asks for the copy and the state together, once each, and draws after both (${first} first)`, async () => {
    const { asked, copy, hello, draftsAre, kept } = await start();
    expect(asked.toSorted()).toEqual(["copy", "state"]);
    const answers = [() => copy.resolve(COPY), () => hello.resolve(HELLO)];
    if (first === "state") answers.reverse();
    answers[0]!();
    await settled();
    expect(drawn()).toEqual([]);
    answers[1]!();
    await settled();
    expect(drawn()).toEqual(["interface"]);
    // The words were in the page's storage by then.
    expect(kept.get(WORDS)).toBe("Water the beds");
    expect(draftsAre).toHaveBeenCalledOnce();
    expect(asked).toHaveLength(2);
  });

it("#7268: without the copy the app starts on the words its own storage has", async () => {
  const { asked, copy, hello, draftsAre, kept } = await start([[WORDS, "Still here"]]);
  copy.reject(new Error("Not available"));
  hello.resolve(HELLO);
  await settled();
  expect(drawn()).toEqual(["interface"]);
  expect(asked.toSorted()).toEqual(["copy", "state"]);
  expect(kept.get(WORDS)).toBe("Still here");
  expect(draftsAre).not.toHaveBeenCalled();
});

for (const has of ["with", "without"])
  it(`#7268: without the state the page says the app could not start, ${has} the copy, and no word is lost`, async () => {
    const { copy, hello, kept } = await start(has === "with" ? [] : [[WORDS, "Water the beds"]]);
    hello.reject(new Error("The engine didn't start."));
    await settled();
    if (has === "with") copy.resolve(COPY);
    else copy.reject(new Error("Not available"));
    await settled();
    expect(drawn()).toEqual(["failure"]);
    expect(kept.get(WORDS)).toBe("Water the beds");
  });

it("#8165: only an enabled host is asked for a place and only after the draft copy arrives", async () => {
  const { copy, hello, asked, kept } = await start();
  hello.resolve({ ...HELLO, info: { ...HELLO.info, draftReturn: true } });
  await settled();
  expect(asked).not.toContain("take");
  copy.resolve(COPY);
  await settled();
  expect(asked.filter((name) => name === "take")).toHaveLength(1);
  expect(asked).not.toContain("save");
  expect(kept.get(WORDS)).toBe("Water the beds");
  expect(drawn()).toEqual(["interface"]);
});
