// The search palette mounted over the engine client's real queue (#2570, F-033): its file
// searches go through the real parser, a viewer session of their own and the client's folder read
// queue to a real engine in this process, over the test socket, and what crosses the wire is
// counted, request by request. A palette asks no longer wanted are never sent; on the same engine's
// return it asks once, afresh; another engine in its place is asked nothing, and none of its text
// reaches it. The test advances the client clock and ends the palette's typing pause. Real file
// reads finish in order, however long the engine takes to answer.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseBridgeCommand,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { machineName } from "../src/format.ts";
import { PAUSE_MS } from "../src/search/rules.ts";
import { createEngineSession, RETRY_FIRST_MS } from "../../engine-client/src/index.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";

type Instance = {
  children: (Instance | string)[];
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
/** The bridge the palette is given, set by each test. */
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");
const { showLinkBox } = await import("../src/thread-links.ts");

// No rows to scroll here. The avatar's styles are present and the clock can watch visibility.
const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    (globalThis as { document?: unknown }).document = Object.assign(new EventTarget(), {
      getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
    });
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

const WAIT = 8_000;

/** Every file search sent, on every socket in order, with its request id and query. */
const searches = (me: Peer) =>
  me.sockets.map((socket) =>
    socket.sent
      .filter((frame) => frame.t === "read" && frame.kind === "bot.workspace.search")
      .map((frame) => ({
        id: String(frame.id),
        query: (frame.payload as { query: string }).query,
      })),
  );
const queries = (me: Peer) =>
  searches(me)
    .flat()
    .map((each) => each.query);

/** Signal when the reply actually reaches the socket, and release it on demand. */
function holdAnswer(me: Peer, kind: string) {
  const held = Promise.withResolvers<void>();
  me.hold.onHeld = held.resolve;
  me.hold.when = (frame) =>
    frame.t === "answer" &&
    me.sockets.some((socket) =>
      socket.sent.some((each) => each.id === frame.id && each.kind === kind),
    );
  return {
    arrived: held.promise,
    free() {
      me.hold.when = null;
      delete me.hold.onHeld;
      for (const each of me.hold.frames.splice(0)) each.deliver();
    },
  };
}

let tree: Renderer | null = null;
let pauses: ReturnType<typeof holdPauses>;
beforeEach(() => {
  pauses = holdPauses();
});
afterEach(async () => {
  try {
    if (tree) await act(() => tree!.unmount());
  } finally {
    tree = null;
    pauses.restore();
  }
});

/**
 * The palette's pause after typing, held until the test lets it go: no wall clock decides whether
 * it ends before or after a connection's change. Every other timer runs as it would.
 */
function holdPauses() {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const held = new Map<object, () => void>();
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== PAUSE_MS) return real.set(run, ms, ...rest);
    const handle = {};
    held.set(handle, run);
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle: unknown) => {
    if (!held.delete(handle as object)) real.clear(handle as Parameters<typeof clearTimeout>[0]);
  }) as typeof clearTimeout;
  return {
    /** How many pauses are running now. */
    running: () => held.size,
    /** Every pause running now ends. */
    end: () =>
      act(async () => {
        const runs = [...held.values()];
        held.clear();
        for (const run of runs) run();
      }),
    restore() {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    },
  };
}

/**
 * A real engine with two bots, each with "garden-plan.txt" in its folder, and the palette open over
 * a viewer of its own: the file search and its end through the real parser and session.
 */
async function open(script: Parameters<typeof engine>[0] = []) {
  const started = await engine(script);
  const me = await peer(started.address);
  for (const name of ["Clover", "Daisy"]) {
    const botId = await bot(me, name);
    writeFileSync(join(started.home, "bots", botId, "garden-plan.txt"), "A note.");
  }
  return { started, ...(await mount(me)) };
}

/** The palette open over a viewer of its own on `me`'s client, as it is now. */
async function mount(me: Peer) {
  const viewer = createEngineSession(me.client, {}, me.clock);
  const asked: string[] = [];
  const replies: Promise<unknown>[] = [];
  let closed = 0;
  let botHomes: BotHome[] | undefined;
  const opened: unknown[] = [];
  bridge = {
    info: { engine: true },
    invoke: (command: { type: string; query?: string }) => {
      if (command.type === "searchFiles") asked.push(`search ${command.query}`);
      if (command.type === "endFileSearches") asked.push("end");
      const reply = viewer.apply(parseBridgeCommand(command) as never);
      replies.push(reply);
      return reply;
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    createElement(SearchPalette, {
      state: { ...me.client.state, ...(botHomes && { botHomes }) } as ClawtrateState,
      mac: true,
      onOpen: (target: unknown) => void opened.push(target),
      onClose: () => (closed += 1),
    });
  await act(async () => {
    tree = create(view());
  });
  const field = () => tree!.root.findAllByProps({ role: "combobox" })[0]!;
  return {
    me,
    /** The text in the field, as drawn. */
    text: () => field().props.value as string,
    viewer,
    asked,
    // Each file reply can start the next bot's read. Flush that work through
    // React before checking the queue again, including on a reconnect.
    async finishSearch() {
      await pauses.end();
      while (replies.length) {
        await act(async () => {
          await Promise.allSettled(replies.splice(0));
        });
      }
    },
    closes: () => closed,
    opens: () => opened.length,
    foot: () => texts(tree!.root.findAllByProps({ className: "s-foot" })[0]!).join(""),
    /** Return in the field, with the Mac's command key when `command`. */
    enter: (command: boolean) =>
      act(async () => {
        const [palette] = tree!.root.findAllByProps({ className: "s-palette" });
        const at = { key: "Enter", metaKey: command, ctrlKey: false, shiftKey: false };
        const quiet = { preventDefault() {}, stopPropagation() {}, nativeEvent: {} };
        (palette!.props.onKeyDown as (event: unknown) => void)({ ...at, ...quiet, target: null });
      }),
    opened,
    /** Lists other computers beside this one. */
    beside(homes: BotHome[]) {
      botHomes = homes;
      return act(async () => tree!.update(view()));
    },
    /** Every result, as a screen reader names it. */
    results: () =>
      tree!.root
        .findAllByProps({ "data-testid": "search-option" })
        .map((each) => String(each.props["aria-label"])),
    press: (name: string) =>
      act(async () => {
        const [option] = tree!.root.findAllByProps({ "aria-label": name, role: "option" });
        (option!.props.onClick as () => void)();
      }),
    /** Draws the palette with the client's state as it is now. */
    refresh: () => act(async () => tree!.update(view())),
    type: (text: string) =>
      act(async () => {
        (field().props.onChange as (event: unknown) => void)({ target: { value: text } });
      }),
    close: () => act(async () => tree!.unmount()).then(() => (tree = null)),
    /** The palette's status lines, as drawn. */
    status: () =>
      tree!.root.findAllByProps({ "data-testid": "search-status" }).flatMap((each) => texts(each)),
    lines: () => tree!.root.findAllByProps({ className: "s-line" }).flatMap((each) => texts(each)),
  };
}

/** The text an element draws, its pieces in order. */
function texts(node: Instance | string | unknown): string[] {
  if (typeof node === "string") return [node];
  if (typeof node !== "object" || node === null || !("props" in node)) return [];
  const children = (node as Instance).props.children;
  const all = Array.isArray(children) ? children : [children];
  const out = all.flatMap((child) => texts(child));
  return out.length > 0 && typeof children !== "object" ? [out.join("")] : out;
}

it("#9378: a link in an open chat is not found once the chat is settled, when nothing could open it", async () => {
  const at = await open([[{ type: "say", pieces: ["See https://example.com/beds for it."] }]]);
  const { me } = at;
  const botId = me.client.state.bots[0]!.id;
  const { key } = await me.apply({ type: "newTask", botId, label: "Beds" });
  await me.apply({ type: "openSession", key });
  await until(me.client, (s) => s.transcripts[key]?.status === "ready");
  await me.apply({ type: "sendMessage", key, text: "Go", mode: "auto", attachmentIds: [] });
  await until(me.client, (s) => s.transcripts[key]!.items.some((i) => i.role === "assistant"));
  await at.refresh();
  await at.type("example.com");
  await at.finishSearch();
  const links = () => at.results().filter((each) => each.startsWith("Link"));
  expect(links()).toEqual([expect.stringContaining("Beds")]);
  const { connection } = me.client.state;
  const stamp = { gatewayId: connection.gatewayId, target: connection.target };
  await me.apply({ type: "archiveTask", key, stop: false, stamp });
  await until(me.client, (s) => !s.tasksByBot[botId]!.some((t) => t.key === key));
  await at.refresh();
  expect(links()).toEqual([]);
  at.viewer.dispose();
});

describe("a file search that stopped early", () => {
  it("#7327: says whose files weren't all searched, beside those it found and beside No results", async () => {
    const at = await open();
    const [clover, daisy] = at.me.client.state.bots;
    const folder = (botId: string, ...more: string[]) =>
      join(at.started.home, "bots", botId, ...more);
    // Whole folders: nothing more to say.
    await at.type("garden");
    await at.finishSearch();
    expect(at.lines()).toEqual([]);
    // One more file of the name than a search gives.
    for (let n = 0; n <= 100; n += 1) writeFileSync(folder(clover!.id, `tide-${n}.txt`), "A note.");
    await at.type("tide-");
    await at.finishSearch();
    expect(at.lines()).toEqual([`Not all of ${clover!.name}'s files were searched.`]);
    // A folder deeper than a search goes, and nothing of the name above it.
    mkdirSync(folder(daisy!.id, ...Array.from({ length: 34 }, () => "d")), { recursive: true });
    await at.type("harbour");
    await at.finishSearch();
    expect(at.lines()).toEqual([`Not all of ${daisy!.name}'s files were searched.`]);
    expect(at.status().join(" ")).toBe("No results for “harbour”.");
    at.viewer.dispose();
  });
});

describe("Search with several computers", () => {
  it("#7960: bot and chat results show and announce both Mac names and distinguish matching bots", async () => {
    const at = await open();
    const { state } = at.me.client;
    const moss = {
      ...state.bots[0]!,
      id: "moss",
      name: "Moss",
      theme: "Garden",
      isDefault: false,
    };
    const chat = {
      key: "t9",
      botId: moss.id,
      title: "Mossy roof",
      status: "idle",
      updatedAt: null,
    };
    const mac = {
      id: "background",
      name: "This Mac",
      current: false,
      connected: true,
      bots: [moss],
      tasksByBot: { moss: [chat] },
    } as unknown as BotHome;
    const own = "This Mac, while Clawtrate is open";
    await at.beside([
      { id: "studio", name: "Studio", current: true, connected: true, bots: [], tasksByBot: {} },
      { ...mac, thisMac: true },
      {
        ...mac,
        id: "own",
        name: own,
        kind: "here",
        bots: [moss, { ...moss, id: "fern" }],
      },
    ]);
    await at.type("moss");
    await at.finishSearch();
    const first = "1 of 2 · Moss · Garden";
    const second = "2 of 2 · Moss · Garden";
    expect(at.results()).toEqual([
      "Bot Moss, Garden, on This Mac",
      `Bot ${first}, on ${own}`,
      `Bot ${second}, on ${own}`,
      "Task Mossy roof, Moss on This Mac",
      `Task Mossy roof, ${first} on ${own}`,
    ]);
    const shown = (node: Instance | string): string =>
      typeof node === "string" ? node : node.children.map(shown).join("");
    const lines = (className: string) => tree!.root.findAllByProps({ className }).map(shown);
    expect(lines("s-first")).toEqual(["Moss", first, second, "Mossy roof", "Mossy roof"]);
    expect(lines("s-second")).toEqual([
      "Garden · This Mac",
      own,
      own,
      "Moss · This Mac",
      `${first} · ${own}`,
    ]);
    await at.press(`Bot ${second}, on ${own}`);
    expect(at.opened).toEqual([{ kind: "away", homeId: "own", botId: "fern" }]);
    at.viewer.dispose();
  });

  it.each(["bot", "chat"])(
    "#8128: Return waits for the selected %s on another computer or a new choice",
    async (kind) => {
      const at = await open();
      const bot = at.me.client.state.bots[0]!;
      const { key } = await at.me.apply({
        type: "newTask",
        botId: bot.id,
        label: bot.name + " notes",
      });
      await until(
        at.me.client,
        (state) => !!state.tasksByBot[bot.id]?.some((task) => task.key === key),
      );
      const { bots, tasksByBot } = at.me.client.state;
      const here: BotHome = {
        id: "here",
        name: "This Mac",
        connected: true,
        current: true,
        bots,
        tasksByBot,
      };
      const studio: BotHome = {
        id: "studio",
        name: "Studio",
        connected: true,
        current: false,
        bots,
        tasksByBot,
      };
      await at.beside([here, studio]);
      await at.type(bot.name);
      const result = at
        .results()
        .find(
          (name) =>
            name.startsWith(kind === "bot" ? "Bot " : `Task ${bot.name} notes`) &&
            name.includes("on Studio"),
        );
      expect(result).toBeDefined();
      const [row] = tree!.root.findAllByProps({ role: "option", "aria-label": result });
      await act(async () => (row!.props.onMouseMove as () => void)());
      await at.beside([here, { ...studio, connected: false }]);
      expect(at.results().length).toBeGreaterThan(0);
      await at.enter(false);
      expect(at.opened).toEqual([]);
      await at.beside([here, studio]);
      await at.enter(false);
      expect(at.opened).toEqual([
        { kind: "away", homeId: studio.id, botId: bot.id, ...(kind === "chat" && { key }) },
      ]);
      at.viewer.dispose();
    },
  );

  it("#7325: finds the bots and chats of a connected one by name, says where they are, and what was searched here alone", async () => {
    const at = await open();
    const { state } = at.me.client;
    const on = (id: string, name: string, more: Partial<BotHome>): BotHome =>
      ({
        ...{ id, name, kind: "code", current: false, connected: true, gatewayId: `${id}-engine` },
        ...{ bots: [], tasksByBot: {} },
        ...more,
      }) as BotHome;
    const moss = { ...state.bots[0]!, id: "moss", name: "Moss", theme: null };
    const chat = { key: "t9", botId: "moss", title: "Mossy roof", status: "idle", updatedAt: null };
    const there = { bots: [moss], tasksByBot: { moss: [chat] } } as unknown as Partial<BotHome>;
    const here = on("here", "This Mac", {
      ...{ kind: "here", current: true, gatewayId: state.connection.gatewayId },
      ...{ bots: state.bots, tasksByBot: state.tasksByBot },
    });
    await at.type("moss");
    await at.finishSearch();
    // One computer: nothing to tell apart, and nothing left out.
    expect([at.results(), at.status().join(" ")]).toEqual([[], "No results for “moss”."]);
    const only = `Only messages and files on ${machineName(state.connection)} were searched.`;
    await at.beside([here, on("studio", "Studio", there), on("lab", "Lab", { connected: false })]);
    expect(at.results()).toEqual(["Bot Moss, on Studio", "Task Mossy roof, Moss on Studio"]);
    expect(at.status().join(" ")).toBe(only);
    await at.press("Task Mossy roof, Moss on Studio");
    await at.press("Bot Moss, on Studio");
    expect(at.opened).toEqual([
      { kind: "away", homeId: "studio", botId: "moss", key: "t9" },
      { kind: "away", homeId: "studio", botId: "moss" },
    ]);
    // Nothing by that name anywhere: No results never stands alone.
    await at.type("kayak");
    await at.finishSearch();
    expect(at.status().join(" ")).toContain("No results for “kayak”.");
    expect(at.status().join(" ")).toContain(only);
    at.viewer.dispose();
  });
});

describe("the palette over the engine client's queue: a query no longer wanted (F-033, #2570)", () => {
  // The Files tab's read is out and its answer held, so the palette's first search waits behind it.
  for (const change of ["plan", "x", "", "close"] as const)
    it(`F-033: "garden" waiting, then ${change === "" ? "cleared" : change === "close" ? "closed" : `"${change}"`}: "garden" never goes${change === "plan" ? ', and "plan" goes once for each bot' : ""}`, async () => {
      const at = await open();
      const [first] = at.me.client.state.bots;
      const held = holdAnswer(at.me, "bot.workspace");
      const tab = at.me.apply({ type: "listWorkspace", botId: first!.id, path: "", offset: 0 });
      await held.arrived;
      await at.type("garden");
      await pauses.end();
      expect(at.asked).toContain("search garden");
      expect(queries(at.me)).toEqual([]);
      if (change === "close") await at.close();
      else await at.type(change);
      await pauses.end();
      held.free();
      await tab;
      await at.finishSearch();
      expect(queries(at.me)).not.toContain("garden");
      if (change === "plan") expect(queries(at.me)).toEqual(["plan", "plan"]);
      else expect(queries(at.me)).toEqual([]);
      at.viewer.dispose();
    });
});

describe("a chat found in Search", () => {
  it("#7263: is linked in the chat behind with Command-Return, and opened like any result where no box takes it, as the foot says", async () => {
    const at = await open();
    const [first] = at.me.client.state.bots;
    const { key } = await at.me.apply({ type: "newTask", botId: first!.id, label: "Pond notes" });
    await until(at.me.client, (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .some((task) => task.key === key),
    );
    await at.refresh();
    const linked: string[] = [];
    let can = { shown: true, takes: true };
    const showBox = () =>
      showLinkBox({
        ...{ bot: "Otto", shown: () => can.shown, takes: () => can.takes },
        link: (markdown) => void linked.push(`${at.closes()} ${markdown}`),
      });
    await at.type("pond");
    // No chat open; one whose box another page hides; and the found chat itself, or one it links.
    for (const cannot of [null, { shown: false, takes: true }, { shown: true, takes: false }]) {
      const end = cannot && showBox();
      if (cannot) can = cannot;
      await at.refresh();
      expect(at.foot()).toBe("↑↓ Move · ↵ Open · Esc Close");
      const before = at.opens();
      await at.enter(true);
      expect([at.opens() - before, linked, at.closes()]).toEqual([1, [], 0]);
      end?.();
    }
    can = { shown: true, takes: true };
    const end = showBox();
    await at.refresh();
    expect(at.foot()).toBe("↑↓ Move · ↵ Open · ⌘↵ Link in this chat · Esc Close");
    const before = at.opens();
    await at.enter(false);
    expect([at.opens() - before, linked]).toEqual([1, []]);
    await at.enter(true);
    // Search is gone first, so the focus the box takes stays there.
    expect(linked).toEqual([expect.stringMatching(new RegExp(`^1 .*/${key}\\)$`))]);
    expect(at.opens() - before).toBe(1);
    end();
    at.viewer.dispose();
  });
});

describe("the palette over the engine client's queue: its connection ends and comes back (F-033, #2570)", () => {
  /** The socket closes; the client goes reconnecting, and the palette is drawn so. */
  async function drop(at: Awaited<ReturnType<typeof open>>) {
    const hello = at.me.client.state.connection.hello;
    at.me.sockets.at(-1)!.socket.close();
    await until(at.me.client, ({ connection }) => connection.status === "reconnecting");
    await at.refresh();
    return hello;
  }
  /** The same engine comes back; the palette is drawn connected again. */
  async function back(at: Awaited<ReturnType<typeof open>>, hello: number) {
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await at.refresh();
    await at.finishSearch();
  }

  it("F-033: still open on the same engine, it asks once afresh, for the text typed while it was away, as new requests", async () => {
    const at = await open();
    await at.type("garden");
    await at.finishSearch();
    expect(queries(at.me)).toEqual(["garden", "garden"]);
    const before = searches(at.me).flat();
    const hello = await drop(at);
    // Away: the existing offline line, no refusal and no timeout said.
    expect(at.status().join(" ")).toContain("Messages and files weren't searched.");
    expect(at.lines().join(" ")).not.toMatch(/refused|didn't answer/);
    await at.type("plan");
    await pauses.end();
    expect(searches(at.me).flat()).toEqual(before);
    await back(at, hello);
    // One batch, for "plan", on the new connection, under ids never used before.
    const after = searches(at.me).at(-1)!;
    expect(after.map((each) => each.query)).toEqual(["plan", "plan"]);
    for (const each of after) expect(before.map((old) => old.id)).not.toContain(each.id);
    expect(new Set(after.map((each) => each.id)).size).toBe(2);
    expect(queries(at.me).filter((query) => query === "garden")).toHaveLength(2);
    at.viewer.dispose();
  });

  it("F-033: closed while away, nothing goes when the engine comes back", async () => {
    const at = await open();
    await at.type("garden");
    await at.finishSearch();
    const hello = await drop(at);
    await at.close();
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await at.finishSearch();
    expect(searches(at.me).at(-1)).toEqual([]);
    at.viewer.dispose();
  });

  it("F-033: a search cut off by the connection ending is said with the offline line, and goes again only as the one fresh batch", async () => {
    const at = await open();
    const held = holdAnswer(at.me, "bot.workspace.search");
    await at.type("garden");
    await pauses.end();
    await held.arrived;
    expect(queries(at.me)).toEqual(["garden"]);
    const hello = await drop(at);
    held.free();
    await at.finishSearch();
    await at.refresh();
    expect(at.status().join(" ")).toContain("Messages and files weren't searched.");
    expect(at.lines().join(" ")).not.toMatch(/refused|didn't answer|waiting for another folder/);
    await back(at, hello);
    expect(searches(at.me).map((socket) => socket.length)).toEqual([1, 2]);
    at.viewer.dispose();
  });

  it("F-033: a timeout alone, and then its late answer, start nothing", async () => {
    const at = await open();
    const held = holdAnswer(at.me, "bot.workspace.search");
    await at.type("garden");
    await pauses.end();
    await held.arrived;
    expect(queries(at.me)).toEqual(["garden"]);
    at.me.clock.advance(WAIT);
    await at.finishSearch();
    await at.refresh();
    expect(at.lines()).toContain("Clover: your computer didn't answer in 8 seconds.");
    await pauses.end();
    held.free();
    await at.finishSearch();
    expect(queries(at.me)).toEqual(["garden"]);
    at.viewer.dispose();
  });

  it("F-033: another engine at the same address is asked nothing, and the palette closes", async () => {
    const at = await open();
    await at.type("garden");
    await at.finishSearch();
    expect(queries(at.me)).toEqual(["garden", "garden"]);
    await at.started.close();
    await until(at.me.client, ({ connection }) => connection.status === "reconnecting");
    await at.refresh();
    const fresh = await engine([]);
    at.me.routeTo(fresh);
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(at.me.client, (state) => state.connection.gatewayId === fresh.engineId);
    expect(at.me.sockets.at(-1)!.requested).toBe(at.started.address);
    await at.refresh();
    await at.finishSearch();
    expect(at.closes()).toBe(1);
    expect(searches(at.me).slice(1).flat()).toEqual([]);
    at.viewer.dispose();
  });

  it("F-033: opened while its client still connects, it asks once, when the engine first welcomes it", async () => {
    // The engine names its computer: the machine the palette's lines name changes at the welcome.
    const started = await engine([], {
      computer: { host: "studio-mini", os: "macOS 26.1", arch: "arm64" },
    });
    const owner = await peer(started.address);
    for (const name of ["Clover", "Daisy"]) {
      const botId = await bot(owner, name);
      writeFileSync(join(started.home, "bots", botId, "garden-plan.txt"), "A note.");
    }
    const me = await peer(started.address);
    expect(me.client.state.connection.gatewayId).toBeNull();
    const at = await mount(me);
    await at.type("garden");
    await pauses.end();
    await until(me.client, ({ connection }) => connection.gatewayId === started.engineId);
    await until(me.client, (state) => state.bots.length === 2);
    await at.refresh();
    await at.finishSearch();
    expect(searches(me)).toEqual([
      [expect.objectContaining({ query: "garden" }), expect.objectContaining({ query: "garden" })],
    ]);
    expect(at.closes()).toBe(0);
    at.viewer.dispose();
  });

  it("F-033: a query still in its pause when the connection drops and comes back is asked once: one batch, not two", async () => {
    const at = await open();
    await at.type("garden");
    await at.finishSearch();
    // Typed while connected: its pause is held, and the drop and the return both come inside it.
    await at.type("plan");
    expect(pauses.running()).toBe(1);
    const hello = await drop(at);
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await at.refresh();
    // The return started its own batch and cleared the pause: letting pauses end adds nothing.
    await at.finishSearch();
    expect(
      searches(at.me)
        .at(-1)!
        .map((each) => each.query),
    ).toEqual(["plan", "plan"]);
    // Both bots' files are shown: nothing is left searching.
    expect(at.status().join(" ")).not.toContain("Searching");
    at.viewer.dispose();
  });
});

describe("the palette over the engine client's queue: another engine takes the address (F-033, #2570)", () => {
  /** Every read on the latest socket whose payload carries `text`, by kind. */
  const readsWith = (me: Peer, text: string) =>
    me.sockets
      .at(-1)!
      .sent.filter((frame) => frame.t === "read" && JSON.stringify(frame.payload).includes(text))
      .map((frame) => frame.kind);

  /**
   * Engine A closes, and engine B answers at its address with two bots of its own, each with
   * a file the old text would find; the client is welcomed by B. Nothing of the palette is drawn.
   */
  async function replace(me: Peer, at: { address: string; close(): Promise<void> }) {
    await at.close();
    await until(me.client, ({ connection }) => connection.status === "reconnecting");
    const fresh = await engine([]);
    me.routeTo(fresh);
    const owner = await peer(fresh.address);
    for (const name of ["Fern", "Pond"]) {
      const botId = await bot(owner, name);
      writeFileSync(join(fresh.home, "bots", botId, "garden-plan.txt"), "A note.");
    }
    return {
      fresh,
      /** B welcomes the client: the client's state shows B and its two bots. */
      async welcome() {
        me.clock.advance(RETRY_FIRST_MS);
        await until(
          me.client,
          (state) => state.connection.gatewayId === fresh.engineId && state.bots.length === 2,
        );
        expect(me.sockets.at(-1)!.requested).toBe(at.address);
      },
    };
  }

  /** The palette closed for B: reopened on B, it holds no text of A. */
  async function reopenedHoldsNothing(me: Peer) {
    await act(async () => tree?.unmount());
    tree = null;
    const again = await mount(me);
    expect(again.text()).toBe("");
    again.viewer.dispose();
  }

  // Review's five boundary cases: when the text was typed, and what the palette drew in between.
  for (const mode of [
    "typed, B welcomes inside the pause, offline drawn",
    "typed, B welcomes inside the pause, nothing drawn between",
    "typed while away",
    "asked on A, offline drawn",
    "asked on A, nothing drawn between",
  ] as const)
    it(`F-033: ${mode}: B gets none of A's text, and the palette closes`, async () => {
      const at = await open();
      if (mode.startsWith("asked")) {
        await at.type("garden");
        await at.finishSearch();
        expect(readsWith(at.me, "garden")).toContain("bot.workspace.search");
      }
      if (mode.includes("inside the pause")) await at.type("garden");
      const b = await replace(at.me, at.started);
      if (mode.includes("offline drawn") || mode === "typed while away") await at.refresh();
      if (mode === "typed while away") await at.type("garden");
      await b.welcome();
      await at.refresh();
      await at.finishSearch();
      expect(readsWith(at.me, "garden")).toEqual([]);
      expect(at.closes()).toBe(1);
      await reopenedHoldsNothing(at.me);
      at.viewer.dispose();
    });

  it("F-033: A with no bots, the text typed, B with bots in the very next drawing: B gets none of it, the palette closes and holds no text when reopened", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    await until(me.client, ({ connection }) => connection.gatewayId === started.engineId);
    const at = await mount(me);
    await at.type("garden");
    await at.finishSearch();
    const b = await replace(me, started);
    await b.welcome();
    await at.refresh();
    await at.finishSearch();
    expect(readsWith(me, "garden")).toEqual([]);
    expect(at.closes()).toBe(1);
    await reopenedHoldsNothing(me);
    at.viewer.dispose();
  });

  it("F-033: searches asked on A and held before the bridge took them, let go after B welcomes: B gets none of them", async () => {
    const at = await open();
    const asked = bridge.invoke.bind(bridge);
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const held: string[] = [];
    bridge.invoke = (async (command: { type: string }) => {
      if (command.type === "searchFiles" || command.type === "searchMessages") {
        held.push(command.type);
        await gate;
      }
      return asked(command as never);
    }) as typeof bridge.invoke;
    await at.type("garden");
    await pauses.end();
    expect([...new Set(held)].sort()).toEqual(["searchFiles", "searchMessages"]);
    const b = await replace(at.me, at.started);
    await b.welcome();
    // In order, before the palette draws anything of B.
    letGo();
    await at.finishSearch();
    expect(readsWith(at.me, "garden")).toEqual([]);
    await at.refresh();
    expect(at.closes()).toBe(1);
    at.viewer.dispose();
  });

  it("F-033: B welcomed while the palette still draws A, and A's pause ends before the next drawing: B gets none of it", async () => {
    const at = await open();
    await at.type("garden");
    expect(pauses.running()).toBe(1);
    const b = await replace(at.me, at.started);
    await b.welcome();
    await at.finishSearch();
    expect(readsWith(at.me, "garden")).toEqual([]);
    await at.refresh();
    expect(at.closes()).toBe(1);
    at.viewer.dispose();
  });

  it("F-033: the same engine welcoming again with nothing drawn in between gets one fresh batch, and the palette stays open with its text", async () => {
    const at = await open();
    // #3995: the second search cannot start until the first bot answers.
    const held = holdAnswer(at.me, "bot.workspace.search");
    await at.type("garden");
    await pauses.end();
    await held.arrived;
    expect(queries(at.me)).toEqual(["garden"]);
    held.free();
    await at.finishSearch();
    expect(queries(at.me)).toEqual(["garden", "garden"]);
    const hello = at.me.client.state.connection.hello;
    at.me.sockets.at(-1)!.socket.close();
    await until(at.me.client, ({ connection }) => connection.status === "reconnecting");
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await at.refresh();
    await at.finishSearch();
    expect(at.closes()).toBe(0);
    expect(at.text()).toBe("garden");
    expect(
      searches(at.me)
        .at(-1)!
        .map((each) => each.query),
    ).toEqual(["garden", "garden"]);
    const messages = at.me.sockets
      .at(-1)!
      .sent.filter((frame) => frame.kind === "messages.search").length;
    expect(messages).toBe(1);
    at.viewer.dispose();
  });

  // Opened while the client reconnects to A: the palette belongs to A, though no search can go.
  for (const opening of ["first opened", "closed and opened again"] as const)
    it(`F-033: ${opening} while reconnecting from A, the text typed, B welcomes: B gets none of it, the palette closes and holds no text when reopened`, async () => {
      const a = await engine([]);
      const me = await peer(a.address);
      for (const name of ["Clover", "Daisy"]) await bot(me, name);
      const before = opening === "closed and opened again" ? await mount(me) : null;
      const b = await replace(me, a);
      expect(me.client.state.connection).toMatchObject({
        status: "reconnecting",
        gatewayId: a.engineId,
      });
      if (before !== null) {
        await before.refresh();
        await act(async () => tree?.unmount());
        tree = null;
        before.viewer.dispose();
      }
      const at = await mount(me);
      await at.type("garden");
      await pauses.end();
      await b.welcome();
      await at.refresh();
      await at.finishSearch();
      expect(readsWith(me, "garden")).toEqual([]);
      expect(at.closes()).toBe(1);
      await reopenedHoldsNothing(me);
      at.viewer.dispose();
    });
});
