// The search palette mounted over the engine client's real queue (#2570, F-033): its file
// searches go through the real parser, a viewer session of their own and the client's folder read
// queue to a real engine in this process, over the test socket, and what crosses the wire is
// counted, request by request. A palette asks no longer wanted are never sent; on the same engine's
// return it asks once, afresh; another engine in its place is asked nothing. Time for the client is
// the test's own clock; the palette's pause after typing is real time.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseBridgeCommand, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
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
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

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
    expect(at.lines()).toContain("Clover: your machine didn't answer in 8 seconds.");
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
    const fresh = await engine([], { port: at.started.port });
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(at.me.client, (state) => state.connection.gatewayId === fresh.engineId);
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
    // Typed while connected: its pause starts, and the drop and the return both come inside it.
    const started = Date.now();
    await at.type("plan");
    const hello = await drop(at);
    at.me.clock.advance(RETRY_FIRST_MS);
    await until(
      at.me.client,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    await at.refresh();
    expect(Date.now() - started).toBeLessThan(250);
    await PAUSE();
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
