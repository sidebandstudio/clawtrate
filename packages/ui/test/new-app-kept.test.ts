// What is typed in New app and not sent is kept for its engine (#7017). Through the real window; a
// restart is a fresh copy of its modules on the same storage. Every name is made up.
import type {
  AppAccess,
  AppSummary,
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, create, setUpRailWorld, storage, type Instance } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<object>()),
  Dialog: ({ children }: { children: ReactNode }) => children,
}));
// A form held only by the mounted page, as in a sandboxed app that keeps no values.
vi.mock("../src/apps/AppSurface.tsx", async () => {
  const { useState } = await import("react");
  return {
    AppSurface({
      app,
      resting,
      onEdited,
    }: {
      app: AppSummary;
      resting?: boolean;
      onEdited?: (edited: boolean) => void;
    }) {
      const [value, change] = useState("");
      return createElement("input", {
        name: app.id,
        value,
        onChange: (event: { target: { value: string } }) => {
          change(event.target.value);
          onEdited?.(!!event.target.value);
        },
        disabled: resting,
      });
    },
  };
});
setUpRailWorld();

beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const page = { createElement: element, querySelectorAll: () => [], getElementById: () => null };
  Object.assign(globalThis.document, page, { head: element() });
  Object.assign(globalThis.window, { dispatchEvent: () => true });
  // As a browser's lists what it keeps.
  Object.defineProperties(localStorage, {
    length: { get: () => storage.size },
    key: { value: (at: number) => [...storage.keys()][at] ?? null },
  });
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

let end = async () => {};
beforeEach(() => storage.clear());
afterEach(async () => {
  await end();
  vi.restoreAllMocks();
});

/** The app started on the engine `first`, with Apps open. `answer` is what the engine says to a Start. */
async function start(first = "e1", answer: () => Promise<unknown> = async () => ({ key: "t9" })) {
  await end();
  vi.resetModules();
  const { emptyActivity, initialState } = await import("@clawtrate/core");
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Shell } = await import("../src/Shell.tsx");
  const { followUnsent } = await import("../src/unsent-here.ts");
  const sent: string[] = [];
  const on = (engine: string): ClawtrateState => {
    const read = { gatewayId: engine, target: 1, connectedAt: 9 };
    const bot = { emoji: null, avatarUrl: null, theme: null, model: null, createdAt: 5 };
    return {
      ...initialState,
      ...{ apps: [], transcripts: {}, activity: emptyActivity },
      connection: {
        ...{ ...initialState.connection, ...read, status: "connected" },
        ...{ gatewayUrl: "ws://engine.example/ws", serverVersion: "1.5.0", apps: true },
        ...{ canOperate: true, canManage: true, engine: true, computer: "this Mac" },
      },
      discovery: {
        ...{ ...initialState.discovery, status: "ready", partial: false },
        ...{ tasksRead: read, botsRead: read },
      },
      bots: [
        { ...bot, id: "otto", name: "Otto", isDefault: false },
        { ...bot, id: "wren", name: "Wren", isDefault: false },
      ],
      tasksByBot: { otto: [], wren: [] },
    } as unknown as ClawtrateState;
  };
  let now = on(first);
  const listeners = new Set<(state: ClawtrateState) => void>();
  let access: AppAccess[] = [];
  const bridge = {
    send: async () => {},
    invoke: (command: BridgeCommand) => {
      if (command.type === "readApp") return Promise.resolve({ access });
      if (command.type !== "createTask") return new Promise(() => {});
      sent.push(`${command.botId}: ${command.text}`);
      return answer();
    },
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
  } as unknown as ClawtrateBridge;
  const draw = (settings: ReactNode = null) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, settings, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(draw(), { createNodeMock: () => null })));
  end = async () => {
    end = async () => {};
    await act(async () => tree.unmount());
  };
  const find = (test: (props: Instance["props"]) => boolean, type = "button") =>
    tree.root.findAll((node) => node.type === type && test(node.props))[0];
  const press = (test: (props: Instance["props"]) => boolean) =>
    act(async () => (find(test)!.props.onClick as () => void)());
  const field = () => find((props) => props.maxLength === 2000, "textarea");
  const openApps = (app: string | null = null) =>
    act(async () => {
      const [rail] = tree.root.findAll(
        ({ type }) => (type as { name?: string }).name === "RailApps",
      );
      (rail!.props.onOpen as (nav: object) => void)({ app, chat: false });
    });
  await openApps();
  return {
    sent,
    openApps,
    async search() {
      await press((props) => props["aria-label"] === "Search");
      return find(
        (props) => props.role === "combobox" && props["aria-label"] === "Search",
        "input",
      )!;
    },
    async findAppResult() {
      const result = find((props) => props["data-kind"] === "app", "div")!;
      await act(async () => (result.props.onClick as () => void)());
    },
    settings: (open: boolean) =>
      act(async () => tree.update(draw(open ? createElement("section") : null))),
    needsYou: () =>
      act(async () => {
        const rail = tree.root.findAll(
          ({ props }) => typeof props.onShowWaiting === "function",
        )[0]!;
        expect((rail.props.onShowWaiting as (only: null) => boolean)(null)).toBe(true);
      }),
    back: (label: string) => press((props) => props["aria-label"] === label),
    page: (id: string) => find((props) => props.name === id, "input"),
    async connection(status: "connected" | "reconnecting") {
      await act(async () => {
        now = { ...now, connection: { ...now.connection, status } };
        for (const listener of listeners) listener(now);
        tree.update(draw());
      });
    },
    async list(apps: AppSummary[], levels: AppAccess[] = []) {
      access = levels;
      await act(async () => {
        now = { ...now, apps };
        for (const listener of listeners) listener(now);
        tree.update(draw());
      });
    },
    open: () => press((props) => props["data-testid"] === "new-app"),
    close: () => press((props) => props["aria-label"] === "Close" && props.title === "Close (Esc)"),
    words: () => field()?.props.value,
    type: (words: string) =>
      act(async () =>
        (field()!.props.onChange as (event: object) => void)({ target: { value: words } }),
      ),
    bot: () =>
      tree.root.findAll(
        ({ props }) => props.onChoose !== undefined && props.choices !== undefined,
      )[0]!,
    submit: () =>
      act(async () => {
        const form = tree.root.findAll(({ type }) => type === "form").at(-1)!;
        (form.props.onSubmit as (event: object) => void)({ preventDefault() {} });
      }),
    async switchHome(
      id: string,
      apps: AppSummary[],
      first: "present" | "ended" | "removed" | "replaced" = "present",
      levels: AppAccess[] = [],
      connection: Partial<ClawtrateState["connection"]> = {},
    ) {
      await act(async () => {
        access = levels;
        const state = on(id);
        const homes = first === "removed" ? ["desk"] : ["studio", "desk"];
        now = {
          ...state,
          apps,
          botHomeId: id,
          connection: { ...state.connection, ...connection },
          botHomes: homes.map((home) => ({
            id: home,
            name: home,
            current: home === id,
            connected: true,
            gatewayId: home === "studio" && first === "replaced" ? "new" : home,
            ...(home === "studio" &&
              first === "ended" && { ended: true as const, connected: false }),
            bots: state.bots,
            tasksByBot: state.tasksByBot,
          })),
        };
        for (const listener of listeners) listener(now);
        tree.update(draw());
      });
    },
    /** Another computer comes into use, and Apps is opened there. */
    async turnTo(engine: string) {
      await act(async () => {
        now = on(engine);
        for (const listener of listeners) listener(now);
        tree.update(draw());
      });
      await openApps();
    },
    /** What the app says a restart would lose, as an update asks before it installs itself. */
    lost() {
      let said: boolean | number = false;
      followUnsent((unsent) => (said = unsent))();
      return said;
    },
  };
}
const isKept = (words: string) => [...storage.values()].some((value) => value.includes(words));

it("#7017: what is typed in New app is there when it opens again, and after a restart, for the bot chosen", async () => {
  const app = await start();
  await app.open();
  await act(async () => (app.bot().props.onChoose as (id: string) => void)("wren"));
  await app.type("Track the tomatoes");
  await app.close();
  expect(app.words()).toBeUndefined();
  await app.open();
  expect(app.words()).toBe("Track the tomatoes");
  expect(app.lost()).toBe(false);
  await app.close();
  const next = await start();
  await next.open();
  expect(next.words()).toBe("Track the tomatoes");
  expect(next.bot().props.value).toBe("wren");
});

it("#7017: a request sent from New app is gone, also after a restart", async () => {
  const app = await start();
  await app.open();
  await app.type("Track the tomatoes");
  expect(isKept("Track the tomatoes")).toBe(true);
  await app.submit();
  expect(app.sent).toEqual(["otto: Make me an app: Track the tomatoes"]);
  expect(isKept("Track the tomatoes")).toBe(false);
  const next = await start();
  await next.open();
  expect(next.words()).toBe("");
});

it("#7017: New app keeps nothing of a request whose answer was lost, and has a refused one back", async () => {
  let failure: Error = Object.assign(new Error("Disconnected"), { unanswered: true });
  const app = await start("e1", async () => Promise.reject(failure));
  await app.open();
  await app.type("Track the tomatoes");
  expect(isKept("Track the tomatoes")).toBe(true);
  await app.submit();
  expect(app.words()).toBe("");
  expect(isKept("Track the tomatoes")).toBe(false);
  failure = new Error("Otto is away.");
  await app.type("Count the beans");
  await app.submit();
  expect(app.words()).toBe("Count the beans");
  const next = await start();
  await next.open();
  expect(next.words()).toBe("Count the beans");
});

it("#7017: a request refused after another computer came into use is back on its own", async () => {
  let refuse!: (failure: Error) => void;
  const app = await start("e1", () => new Promise((_, reject) => (refuse = reject)));
  await app.open();
  await app.type("Track the tomatoes");
  await app.submit();
  await app.turnTo("e2");
  await act(async () => refuse(new Error("Otto is away.")));
  await app.open();
  expect(app.words()).toBe("");
  await app.turnTo("e1");
  await app.open();
  expect(app.words()).toBe("Track the tomatoes");
});

it("#7017: words cleared in New app don't come back", async () => {
  const app = await start();
  await app.open();
  await app.type("Track the tomatoes");
  expect(isKept("Track the tomatoes")).toBe(true);
  await app.type("");
  await app.close();
  await app.open();
  expect(app.words()).toBe("");
  const next = await start();
  await next.open();
  expect(next.words()).toBe("");
});

it("#7017: what is typed in New app shows on its own computer only, and goes when that is removed", async () => {
  const app = await start();
  await app.open();
  await app.type("Track the tomatoes");
  await app.turnTo("e2");
  await app.open();
  expect(app.words()).toBe("");
  await app.type("Count the beans");
  await app.turnTo("e1");
  await app.open();
  expect(app.words()).toBe("Track the tomatoes");
  await app.close();
  const { forgetComputer } = await import("../src/bots/forget-typed.ts");
  forgetComputer("e1");
  await app.turnTo("e2");
  await app.open();
  expect(app.words()).toBe("Count the beans");
  await app.turnTo("e1");
  await app.open();
  expect(app.words()).toBe("");
});

it("#7017: where the storage refuses New app's words they stay here, and an update waits for them", async () => {
  const app = await start();
  await app.open();
  const refuses = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  await app.type("Track the tomatoes");
  await app.close();
  expect(app.lost()).toBe(true);
  await app.open();
  expect(app.words()).toBe("Track the tomatoes");
  refuses.mockRestore();
  await app.type("Track the tomatoes and beans");
  expect(app.lost()).toBe(false);
  expect(isKept("Track the tomatoes and beans")).toBe(true);
});

const sample = (id: string): AppSummary => ({
  id,
  botId: "otto",
  name: id,
  icon: "box",
  tint: "blue",
  saved: true,
  taskId: null,
  pinnedAt: null,
  openedAt: null,
  version: 1,
  proposed: null,
  changed: 0,
  updatedAt: 1,
});

it("#8130: Search keeps the words that found an app only on its own computer", async () => {
  const window = await start("studio");
  await window.switchHome("studio", [sample("garden")]);
  const field = await window.search();
  await act(async () =>
    (field.props.onChange as (event: object) => void)({ target: { value: "garden" } }),
  );
  await window.findAppResult();
  await window.connection("reconnecting");
  await window.connection("connected");
  expect((await window.search()).props.value).toBe("garden");
  await window.findAppResult();
  await window.switchHome("desk", []);
  expect((await window.search()).props.value).toBe("");
});

it.each(["removed", "ended", "replaced"] as const)(
  "#7959: only edited forms stay on another computer and go when it is %s",
  async (change) => {
    const window = await start();
    await window.switchHome("studio", [sample("garden"), sample("expenses")]);
    await window.openApps("garden");
    await act(async () =>
      (window.page("garden")!.props.onChange as (event: object) => void)({
        target: { value: "tomatoes" },
      }),
    );
    await window.openApps("expenses");
    await window.switchHome("desk", []);
    expect(window.page("garden")?.props.value).toBe("tomatoes");
    expect(window.page("garden")?.props.disabled).toBe(true);
    expect(window.page("expenses")).toBeUndefined();
    await window.switchHome("desk", [], change);
    expect(window.page("garden")).toBeUndefined();
  },
);

it("#7959: the computer alone cannot replace a form before it confirms the pairing", async () => {
  const window = await start();
  const garden = sample("garden");
  const pairing = { pairingId: "first" };
  await window.switchHome("studio", [garden], "present", [], pairing);
  await window.openApps("garden");
  await act(async () =>
    (window.page("garden")!.props.onChange as (event: object) => void)({
      target: { value: "tomatoes" },
    }),
  );
  await window.switchHome("desk", []);
  // No library yet, then the engine id but no pairing id.
  await window.switchHome("studio", [], "present", [], { status: "reconnecting", gatewayId: null });
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  await window.switchHome("studio", [garden]);
  await window.openApps("garden");
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  await window.switchHome("studio", [garden], "present", [], pairing);
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  await window.switchHome("studio", [garden], "present", [], { ...pairing, gatewayId: "new" });
  expect(window.page("garden")?.props.value).not.toBe("tomatoes");
});

it.each(["deleted", "given less access"])(
  "#7959: on return the edited form goes if the app was %s",
  async (change) => {
    const window = await start();
    const garden = sample("garden");
    await window.switchHome("studio", [garden], "present", [{ botId: "wren", level: "change" }]);
    await window.openApps("garden");
    await act(async () =>
      (window.page("garden")!.props.onChange as (event: object) => void)({
        target: { value: "tomatoes" },
      }),
    );
    await window.switchHome("desk", []);
    expect(window.page("garden")?.props.value).toBe("tomatoes");
    // A removed bot can take its grant with it without changing the app summary.
    await window.switchHome("studio", change === "deleted" ? [sample("expenses")] : [garden]);
    expect(window.page("garden")).toBeUndefined();
  },
);

it("#7050: an unfinished form survives Back and a chat alongside the two most recent unedited apps", async () => {
  const window = await start();
  await window.list(["garden", "expenses", "trips", "recipes"].map(sample));
  await window.openApps("garden");
  await act(async () =>
    (window.page("garden")!.props.onChange as (event: object) => void)({
      target: { value: "tomatoes" },
    }),
  );
  await window.back("Back to apps");
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  expect(window.page("garden")?.props.disabled).toBe(true);
  await window.back("Back to conversation");
  expect(window.page("garden")?.props.disabled).toBe(true);
  await window.openApps("expenses");
  await window.openApps("garden");
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  expect(window.page("garden")?.props.disabled).toBe(false);
  await window.openApps("trips");
  expect(window.page("expenses")?.props.disabled).toBe(true);
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  await window.openApps("recipes");
  expect(window.page("expenses")).toBeUndefined();
  expect(window.page("trips")?.props.disabled).toBe(true);
  expect(window.page("recipes")?.props.disabled).toBe(false);
  expect(window.page("garden")?.props.value).toBe("tomatoes");
  expect(isKept("tomatoes")).toBe(false);
});

it("#7050: a hidden app ends with its design, listing or computer", async () => {
  const window = await start();
  const garden = sample("garden");
  for (const changed of [[{ ...garden, version: 2 }], []]) {
    await window.list([garden]);
    await window.openApps("garden");
    await window.openApps();
    expect(window.page("garden")).toBeDefined();
    await window.list(changed);
    expect(window.page("garden")).toBeUndefined();
  }
  await window.list([garden]);
  await window.openApps("garden");
  await window.openApps();
  await window.list([{ ...garden, changed: 1, updatedAt: 2 }]);
  expect(window.page("garden")).toBeDefined();
  await window.turnTo("e2");
  expect(window.page("garden")).toBeUndefined();
});

it.each(["Routines", "Settings", "Needs you"])(
  "#7050: an unfinished app entry rests during a visit to %s and is there on return",
  async (place) => {
    const window = await start();
    await window.list([sample("garden")]);
    await window.openApps("garden");
    await act(async () =>
      (window.page("garden")!.props.onChange as (event: object) => void)({
        target: { value: "beans" },
      }),
    );
    if (place === "Routines") await window.back("Routines");
    else if (place === "Settings") await window.settings(true);
    else await window.needsYou();
    expect(window.page("garden")?.props.disabled).toBe(true);
    if (place === "Settings") await window.settings(false);
    else await window.openApps("garden");
    expect(window.page("garden")?.props.value).toBe("beans");
    expect(window.page("garden")?.props.disabled).toBe(false);
  },
);

it("#7050: saving a value while hidden keeps the unfinished entry through a reconnect", async () => {
  const window = await start();
  const garden = sample("garden");
  await window.list([garden]);
  await window.openApps("garden");
  await act(async () =>
    (window.page("garden")!.props.onChange as (event: object) => void)({
      target: { value: "peas" },
    }),
  );
  await window.openApps();
  await window.list([{ ...garden, updatedAt: 2 }]);
  expect(window.page("garden")?.props.value).toBe("peas");
  await window.connection("reconnecting");
  expect(window.page("garden")?.props.disabled).toBe(true);
  await window.connection("connected");
  await window.openApps("garden");
  expect(window.page("garden")?.props.value).toBe("peas");
});

it("#7050: a new grant keeps the hidden page and switching it back to Off closes it", async () => {
  const window = await start();
  const garden = sample("garden");
  await window.list([garden]);
  await window.openApps("garden");
  await window.openApps();
  await window.list([{ ...garden, updatedAt: 2 }], [{ botId: "wren", level: "read" }]);
  expect(window.page("garden")).toBeDefined();
  await window.list([{ ...garden, updatedAt: 3 }]);
  expect(window.page("garden")).toBeUndefined();
});

it.each(["Off", "Can read"])(
  "#7050: reducing access to %s closes a hidden app even alongside a new record",
  async (level) => {
    const window = await start();
    const garden = sample("garden");
    await window.list([garden], [{ botId: "wren", level: "change" }]);
    await window.openApps("garden");
    await window.openApps();
    expect(window.page("garden")).toBeDefined();
    await window.list(
      [{ ...garden, updatedAt: 2, changed: 1 }],
      level === "Off" ? [] : [{ botId: "wren", level: "read" }],
    );
    expect(window.page("garden")).toBeUndefined();
  },
);

it("#7316: a resting edited app survives a design change and still closes on removal", async () => {
  const window = await start();
  const garden = sample("garden");
  await window.list([garden]);
  await window.openApps("garden");
  await act(async () =>
    (window.page("garden")!.props.onChange as (event: object) => void)({
      target: { value: "beans" },
    }),
  );
  await window.openApps();
  await window.list([{ ...garden, version: 2 }]);
  expect(window.page("garden")?.props.value).toBe("beans");
  await window.openApps("garden");
  expect(window.page("garden")?.props.value).toBe("beans");
  await window.list([]);
  expect(window.page("garden")).toBeUndefined();
});
