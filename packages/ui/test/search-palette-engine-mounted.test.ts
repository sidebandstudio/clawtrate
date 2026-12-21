// The search palette mounted over the engine client's real queue (#2570, F-033): its file
// searches go through the real parser, a viewer session of their own and the client's folder read
// queue to a real engine in this process, over the test socket, and what crosses the wire is
// counted, request by request. A palette asks no longer wanted are never sent; on the same engine's
// return it asks once, afresh; another engine in its place is asked nothing, and none of its text
// reaches it. Time for the client is the test's own clock; the palette's pause after typing is real
// time, or held and let go by the test where its timing is the point.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseBridgeCommand, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { PAUSE_MS } from "../src/search/rules.ts";
import { createEngineSession, RETRY_FIRST_MS } from "../../engine-client/src/index.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";

type Instance = {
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

// The palette scrolls its active row into view by id: no page here, so nothing to scroll.
const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    (globalThis as { document?: unknown }).document = { getElementById: () => null };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

const WAIT = 8_000;
/** Past the palette's pause after typing (250 ms), in real time. */
const PAUSE = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
/** Lets the engine's answers and the client's queue run. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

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

/** Holds the engine's answers to this client's reads of `kinds`, until `free`. */
function holdAnswers(me: Peer, kinds: Set<string>) {
  me.hold.when = (frame) =>
    frame.t === "answer" &&
    me.sockets.some((socket) =>
      socket.sent.some((each) => each.id === frame.id && kinds.has(String(each.kind))),
    );
  return {
    free() {
      me.hold.when = null;
      for (const each of me.hold.frames.splice(0)) each.deliver();
    },
  };
}

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  pauses?.restore();
  pauses = null;
});

/**
 * The palette's pause after typing, held until the test lets it go: no wall clock decides whether
 * it ends before or after a connection's change. Every other timer runs as it would.
 */
let pauses: ReturnType<typeof holdPauses> | null = null;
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
async function open() {
  const started = await engine([]);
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
  let closed = 0;
  bridge = {
    info: { engine: true },
    invoke: async (command: { type: string; query?: string }) => {
      if (command.type === "searchFiles") asked.push(`search ${command.query}`);
      if (command.type === "endFileSearches") asked.push("end");
      return viewer.apply(parseBridgeCommand(command) as never);
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    createElement(SearchPalette, {
      state: me.client.state as ClawtrateState,
      mac: true,
      onOpen: () => {},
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
    closes: () => closed,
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

describe("the palette over the engine client's queue: a query no longer wanted (F-033, #2570)", () => {
  // The Files tab's read is out and its answer held, so the palette's first search waits behind it.
  for (const change of ["plan", "x", "", "close"] as const)
    it(`F-033: "garden" waiting, then ${change === "" ? "cleared" : change === "close" ? "closed" : `"${change}"`}: "garden" never goes${change === "plan" ? ', and "plan" goes once for each bot' : ""}`, async () => {
      const at = await open();
      const [first] = at.me.client.state.bots;
      const held = holdAnswers(at.me, new Set(["bot.workspace"]));
      const tab = at.me.apply({ type: "listWorkspace", botId: first!.id, path: "", offset: 0 });
      await settle();
      await at.type("garden");
      await PAUSE();
      expect(at.asked).toContain("search garden");
      expect(queries(at.me)).toEqual([]);
      if (change === "close") await at.close();
      else await at.type(change);
      await PAUSE();
      held.free();
      await tab;
      await settle();
      await settle();
      expect(queries(at.me)).not.toContain("garden");
      if (change === "plan") expect(queries(at.me)).toEqual(["plan", "plan"]);
      else expect(queries(at.me)).toEqual([]);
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
    await PAUSE();
    await settle();
  }

  it("F-033: still open on the same engine, it asks once afresh, for the text typed while it was away, as new requests", async () => {
    const at = await open();
    await at.type("garden");
    await PAUSE();
    await settle();
    expect(queries(at.me)).toEqual(["garden", "garden"]);
    const before = searches(at.me).flat();
    const hello = await drop(at);
    // Away: the existing offline line, no refusal and no timeout said.
    expect(at.status().join(" ")).toContain("Messages and files weren't searched.");
    expect(at.lines().join(" ")).not.toMatch(/refused|didn't answer/);
    await at.type("plan");
    await PAUSE();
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
    await PAUSE();
    await settle();
    const hello = await drop(at);
    await at.close();
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await PAUSE();
    await settle();
    expect(searches(at.me).at(-1)).toEqual([]);
    at.viewer.dispose();
  });

  it("F-033: a search cut off by the connection ending is said with the offline line, and goes again only as the one fresh batch", async () => {
    const at = await open();
    const held = holdAnswers(at.me, new Set(["bot.workspace.search"]));
    await at.type("garden");
    await PAUSE();
    await settle();
    expect(queries(at.me)).toEqual(["garden"]);
    const hello = await drop(at);
    held.free();
    await settle();
    await at.refresh();
    expect(at.status().join(" ")).toContain("Messages and files weren't searched.");
    expect(at.lines().join(" ")).not.toMatch(/refused|didn't answer|waiting for another folder/);
    await back(at, hello);
    expect(searches(at.me).map((socket) => socket.length)).toEqual([1, 2]);
    at.viewer.dispose();
  });

  it("F-033: a timeout alone, and then its late answer, start nothing", async () => {
    const at = await open();
    const held = holdAnswers(at.me, new Set(["bot.workspace.search"]));
    await at.type("garden");
    await PAUSE();
    await settle();
    expect(queries(at.me)).toEqual(["garden"]);
    at.me.clock.advance(WAIT);
    await settle();
    await at.refresh();
    expect(at.lines()).toContain("Clover: your computer didn't answer in 8 seconds.");
    await PAUSE();
    held.free();
    await settle();
    await PAUSE();
    expect(queries(at.me)).toEqual(["garden"]);
    at.viewer.dispose();
  });

  it("F-033: another engine at the same address is asked nothing, and the palette closes", async () => {
    const at = await open();
    await at.type("garden");
    await PAUSE();
    await settle();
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
    await PAUSE();
    await settle();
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
    await PAUSE();
    await until(me.client, ({ connection }) => connection.gatewayId === started.engineId);
    await until(me.client, (state) => state.bots.length === 2);
    await at.refresh();
    await PAUSE();
    await settle();
    expect(searches(me)).toEqual([
      [expect.objectContaining({ query: "garden" }), expect.objectContaining({ query: "garden" })],
    ]);
    expect(at.closes()).toBe(0);
    at.viewer.dispose();
  });

  it("F-033: a query still in its pause when the connection drops and comes back is asked once: one batch, not two", async () => {
    const at = await open();
    await at.type("garden");
    await PAUSE();
    await settle();
    // Typed while connected: its pause is held, and the drop and the return both come inside it.
    pauses = holdPauses();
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
    await pauses.end();
    await settle();
    await PAUSE();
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
        await PAUSE();
        await settle();
        expect(readsWith(at.me, "garden")).toContain("bot.workspace.search");
      }
      if (mode.includes("inside the pause")) await at.type("garden");
      const b = await replace(at.me, at.started);
      if (mode.includes("offline drawn") || mode === "typed while away") await at.refresh();
      if (mode === "typed while away") await at.type("garden");
      await b.welcome();
      await at.refresh();
      await PAUSE();
      await settle();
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
    await PAUSE();
    await settle();
    const b = await replace(me, started);
    await b.welcome();
    await at.refresh();
    await PAUSE();
    await settle();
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
    await PAUSE();
    await settle();
    expect([...new Set(held)].sort()).toEqual(["searchFiles", "searchMessages"]);
    const b = await replace(at.me, at.started);
    await b.welcome();
    // In order, before the palette draws anything of B.
    letGo();
    await settle();
    await settle();
    expect(readsWith(at.me, "garden")).toEqual([]);
    await at.refresh();
    expect(at.closes()).toBe(1);
    at.viewer.dispose();
  });

  it("F-033: B welcomed while the palette still draws A, and A's pause ends before the next drawing: B gets none of it", async () => {
    const at = await open();
    pauses = holdPauses();
    await at.type("garden");
    expect(pauses.running()).toBe(1);
    const b = await replace(at.me, at.started);
    await b.welcome();
    await pauses.end();
    await settle();
    await settle();
    expect(readsWith(at.me, "garden")).toEqual([]);
    await at.refresh();
    expect(at.closes()).toBe(1);
    at.viewer.dispose();
  });

  it("F-033: the same engine welcoming again with nothing drawn in between gets one fresh batch, and the palette stays open with its text", async () => {
    const at = await open();
    await at.type("garden");
    await PAUSE();
    await settle();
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
    await PAUSE();
    await settle();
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
      await PAUSE();
      await b.welcome();
      await at.refresh();
      await PAUSE();
      await settle();
      expect(readsWith(me, "garden")).toEqual([]);
      expect(at.closes()).toBe(1);
      await reopenedHoldsNothing(me);
      at.viewer.dispose();
    });
});
