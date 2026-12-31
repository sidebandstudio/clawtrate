// Settings › Providers on the engine looks at the agents once each time it is opened (#2677): one
// plain look and one pass over the added subscriptions, counted on the wire. Settings is mounted
// for real over a real engine session and test socket, with one added subscription; what crosses
// the socket is the count. A reconnect while it is open asks nothing more, a closed Settings asks
// nothing, and one opened while the engine is away asks once it is back.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseBridgeCommand, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createEngineSession, RETRY_FIRST_MS } from "../../engine-client/src/index.ts";
import { engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Settings, type SettingsSection } from "../src/Settings.tsx";

type Instance = {
  children: (Instance | string)[];
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => Promise<void> | void): Promise<void> };
// Settings reads where focus is, looks for its controls and hears the window hide; there is no
// page here.
const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    (globalThis as { document?: unknown }).document = {
      body: {},
      activeElement: null,
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

/** Lets the engine's answers and the client run. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

/** The agents.look calls this client sent since `from`: plain, and per added subscription. */
const looksSince = (me: Peer, from: number) => {
  const sent = me.sockets.flatMap((socket) => socket.sent).slice(from);
  const all = sent.filter((frame) => frame.t === "call" && frame.kind === "agents.look");
  const named = all.filter((frame) => (frame.payload as { subscription?: string }).subscription);
  return { plain: all.length - named.length, named: named.length };
};
const sentCount = (me: Peer) => me.sockets.flatMap((socket) => socket.sent).length;

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

/** An engine with one added Codex subscription, "Work", and a client welcomed by it. */
async function engineWithWork() {
  const started = await engine([]);
  const me = await peer(started.address);
  await until(me.client, ({ connection }) => connection.status === "connected");
  await me.client.sendingNew("subscription.add", {
    agent: "codex",
    name: "Work",
    home: tempDir("providers-work-"),
  });
  const work = await until(
    me.client,
    (state) => state.accounts.accounts.find((account) => account.label === "Work")?.id,
  );
  const viewer = createEngineSession(me.client, {}, me.clock);
  const bridge = {
    info: { engine: true },
    getState: () => me.client.state,
    subscribe: (listener: () => void) => me.client.store.subscribe(listener),
    send: (command: never) => viewer.apply(parseBridgeCommand(command) as never),
    invoke: (command: never) => viewer.apply(parseBridgeCommand(command) as never),
  } as unknown as ClawtrateBridge;
  /** Settings opened on `section` (and a subscription's page), as the shell opens it. */
  const settings = (section: SettingsSection | null, initialAccount: string | null = null) => {
    const state = me.client.state as ClawtrateState;
    return createElement(BridgeProvider, {
      bridge,
      children: createElement(Settings, {
        connection: state.connection,
        info: { engine: true } as never,
        accounts: state.accounts,
        bots: state.bots,
        waitingMessages: "",
        initialSection: section,
        initialAccount,
        updateReading: {} as never,
        onClose: () => {},
      }),
    });
  };
  const open = async (
    section: SettingsSection | null = "accounts",
    account: string | null = null,
  ) => {
    await act(async () => {
      tree = create(settings(section, account));
    });
    await settle();
  };
  /** Another page chosen in Settings' list. */
  const choose = async (name: string) => {
    const text = (node: Instance | string): string =>
      typeof node === "string" ? node : node.children.map(text).join("");
    const item = tree!.root
      .findAllByProps({ className: "b-nav-item" })
      .find((each) => text(each) === name)!;
    await act(async () => (item.props.onClick as () => void)());
    await settle();
  };
  const redraw = (section: SettingsSection = "accounts") =>
    act(async () => tree!.update(settings(section)));
  const close = async () => {
    await act(async () => tree!.unmount());
    tree = null;
  };
  /** The socket drops; the same engine welcomes the client again. */
  const reconnect = async (whileShown: boolean) => {
    const hello = me.client.state.connection.hello;
    await act(async () => {
      me.sockets.at(-1)!.socket.close();
      await until(me.client, ({ connection }) => connection.status === "reconnecting");
    });
    if (whileShown) await redraw();
    await act(async () => {
      me.clock.advance(RETRY_FIRST_MS);
      await until(
        me.client,
        ({ connection }) => connection.status === "connected" && connection.hello > hello,
      );
    });
    if (whileShown) await redraw();
    await settle();
  };
  return { me, work, open, choose, close, redraw, reconnect, viewer };
}

describe("Settings › Providers on the engine: one look at the agents per opening (#2677)", () => {
  it("an opening sends one plain look and one look of the added subscription; a second opening the same", async () => {
    const at = await engineWithWork();
    let from = sentCount(at.me);
    await at.open();
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 1 });
    await at.close();
    from = sentCount(at.me);
    await at.open();
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 1 });
    at.viewer.dispose();
  });

  it("a reconnect while it is shown sends no look; with Settings closed, none either", async () => {
    const at = await engineWithWork();
    await at.open();
    let from = sentCount(at.me);
    await at.reconnect(true);
    expect(looksSince(at.me, from)).toEqual({ plain: 0, named: 0 });
    await at.close();
    from = sentCount(at.me);
    await at.reconnect(false);
    expect(looksSince(at.me, from)).toEqual({ plain: 0, named: 0 });
    at.viewer.dispose();
  });

  it("opened while the engine is away: nothing while away, then the one look once it is back", async () => {
    const at = await engineWithWork();
    const hello = at.me.client.state.connection.hello;
    await act(async () => {
      at.me.sockets.at(-1)!.socket.close();
      await until(at.me.client, ({ connection }) => connection.status === "reconnecting");
    });
    const from = sentCount(at.me);
    await at.open();
    expect(looksSince(at.me, from)).toEqual({ plain: 0, named: 0 });
    await act(async () => {
      at.me.clock.advance(RETRY_FIRST_MS);
      await until(
        at.me.client,
        ({ connection }) => connection.status === "connected" && connection.hello > hello,
      );
    });
    await at.redraw();
    await settle();
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 1 });
    at.viewer.dispose();
  });

  it("opened by View in Providers, on the subscription's own page: the same one look", async () => {
    const at = await engineWithWork();
    const from = sentCount(at.me);
    await at.open("accounts", at.work);
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 1 });
    at.viewer.dispose();
  });

  it("#6766: opened directly, on General, Settings looks at no agent; Providers chosen next looks once, and General again not at all", async () => {
    const at = await engineWithWork();
    let from = sentCount(at.me);
    await at.open(null);
    expect(looksSince(at.me, from)).toEqual({ plain: 0, named: 0 });
    await at.choose("Providers");
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 1 });
    from = sentCount(at.me);
    await at.choose("General");
    expect(looksSince(at.me, from)).toEqual({ plain: 0, named: 0 });
    at.viewer.dispose();
  });

  it("opened on another section: its one plain look on opening stays as it was, and no subscription is looked at", async () => {
    const at = await engineWithWork();
    const from = sentCount(at.me);
    await at.open("appearance");
    expect(looksSince(at.me, from)).toEqual({ plain: 1, named: 0 });
    at.viewer.dispose();
  });
});
