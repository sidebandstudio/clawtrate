// The push address this phone keeps (#5925). It is given back to the sender at each launch, so a
// computer the phone can't reach then still holds a live one. A computer removed without hearing it
// would keep sending to it, so the phone then moves to a new address.

import { createStore, type ClawtrateState, type KeyValueStore } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PushHost } from "../src/host/push.ts";
import { createPush } from "../src/push.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The sender, keeping this phone's one token: an address given back stays, and anything else moves
 * the token to a new address, so the old one reaches nobody.
 */
function senderStub() {
  const sender = { live: "", made: 0, given: [] as (string | undefined)[], down: false, tries: 0 };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sender.tries += 1;
    if (sender.down) throw new TypeError("Network request failed");
    const { address } = JSON.parse(String(init.body)) as { address?: string };
    sender.given.push(address);
    if (address === undefined || address !== sender.live) sender.live = `address-${++sender.made}`;
    return Response.json({ address: sender.live });
  });
  return sender;
}

/** A phone whose Keychain and settings outlast each launch of the app. */
function phone() {
  const items = new Map<string, string>();
  // The Keychain refuses a read while the phone is locked.
  const lock = { on: false };
  const keychain: KeyValueStore = {
    get: async (key) => {
      if (lock.on) throw new Error("The keychain is locked.");
      return items.get(key) ?? null;
    },
    set: async (key, value) => void items.set(key, value),
    delete: async (key) => void items.delete(key),
  };
  const settings = new Map<string, string>();
  const kept = {
    get: (key: string) => settings.get(key) ?? null,
    set: settings.set.bind(settings),
  };
  /** A launch: each computer the phone is paired with gets its own push, as its runtime makes. */
  const launch = () => {
    const host: PushHost = {
      sender: "https://push.example.invalid",
      system: {
        permission: async () => "granted",
        ask: async () => "granted",
        registration: async () => ({ apnsToken: "a1b2c3", environment: "development" }),
      },
      briefs: null,
      keychain,
    };
    return (engineId: string) => {
      const taken: Record<string, unknown>[] = [];
      const store = createStore({
        connection: { gatewayId: engineId, pushKinds: true, status: "connected" },
        bots: [],
      } as unknown as ClawtrateState);
      const call = async (kind: string, payload: Record<string, unknown>) => {
        if (kind === "device.push.set") taken.push(payload);
        return null;
      };
      const push = createPush(
        host,
        { bot: () => undefined, call, store, onShell: () => () => {} },
        kept,
        engineId,
      );
      const away = () =>
        store.update((state) => ({
          ...state,
          connection: { ...state.connection, status: "disconnected" },
        }));
      return { push, taken, away };
    };
  };
  return { items, settings, launch, lock };
}

describe("#5925: the push address an iPhone keeps", () => {
  it("#5925: is given back at the next launch, so every computer keeps the one it holds", async () => {
    const sender = senderStub();
    const { items, settings, launch } = phone();
    const first = launch()("engine-office");
    first.push.connected();
    await vi.waitFor(() => expect(first.taken).toEqual([{ address: "address-1" }]));

    const computer = launch();
    const home = computer("engine-home");
    const office = computer("engine-office");
    home.push.connected();
    office.push.connected();
    await vi.waitFor(() => {
      expect(home.taken).toEqual([{ address: "address-1" }]);
      expect(office.taken).toEqual([{ address: "address-1" }]);
    });
    expect(sender.given).toEqual([undefined, "address-1"]);
    // In the Keychain, never in the settings a backup takes.
    expect([...items.values()]).toEqual(["address-1"]);
    expect(JSON.stringify([...settings])).not.toContain("address-1");
  });

  it("#5925: a launch with the phone locked registers nothing, and gives the kept address back once it is unlocked", async () => {
    const sender = senderStub();
    const { lock, launch } = phone();
    const first = launch()("engine-office");
    first.push.connected();
    await vi.waitFor(() => expect(first.taken).toEqual([{ address: "address-1" }]));

    lock.on = true;
    const office = launch()("engine-office");
    office.push.connected();
    await new Promise((resolve) => setTimeout(resolve, 50));
    office.push.connected();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sender.given).toEqual([undefined]);
    expect(office.taken).toEqual([]);

    lock.on = false;
    office.push.foreground(true);
    await vi.waitFor(() => expect(office.taken).toEqual([{ address: "address-1" }]));
    expect(sender.given).toEqual([undefined, "address-1"]);
  });

  it("#5925: one the sender doesn't know is replaced by the one it answers, for every computer", async () => {
    const sender = senderStub();
    const { items, launch } = phone();
    const first = launch()("engine-office");
    first.push.connected();
    await vi.waitFor(() => expect(first.taken).toEqual([{ address: "address-1" }]));

    // The sender lost it, so it answers a new one.
    sender.live = "";
    const computer = launch();
    const home = computer("engine-home");
    const office = computer("engine-office");
    home.push.connected();
    office.push.connected();
    await vi.waitFor(() => {
      expect(home.taken).toEqual([{ address: "address-2" }]);
      expect(office.taken).toEqual([{ address: "address-2" }]);
    });
    const lab = computer("engine-lab");
    lab.push.connected();
    await vi.waitFor(() => expect(lab.taken).toEqual([{ address: "address-2" }]));
    expect([...items.values()]).toEqual(["address-2"]);

    const next = launch()("engine-home");
    next.push.connected();
    await vi.waitFor(() => expect(next.taken).toEqual([{ address: "address-2" }]));
    expect(sender.given).toEqual([undefined, "address-1", "address-2"]);
  });

  it("#5925: moves to a new one when a computer is removed without hearing it, and the computers left get it", async () => {
    const sender = senderStub();
    const { items, launch } = phone();
    const computer = launch();
    const home = computer("engine-home");
    const office = computer("engine-office");
    const lab = computer("engine-lab");
    for (const each of [home, office, lab]) each.push.connected();
    await vi.waitFor(() => {
      for (const each of [home, office, lab])
        expect(each.taken).toEqual([{ address: "address-1" }]);
    });

    lab.away();
    home.away();
    home.push.renew();
    await vi.waitFor(() => expect(office.taken.at(-1)).toEqual({ address: "address-2" }));
    expect(sender.given.at(-1)).toBeUndefined();
    expect(home.taken).toEqual([{ address: "address-1" }]);
    expect([...items.values()]).toEqual(["address-2"]);
    // A computer away then gets it with its next connection.
    expect(lab.taken).toEqual([{ address: "address-1" }]);
    lab.push.connected();
    await vi.waitFor(() => expect(lab.taken.at(-1)).toEqual({ address: "address-2" }));

    const next = launch()("engine-office");
    next.push.connected();
    await vi.waitFor(() => expect(next.taken).toEqual([{ address: "address-2" }]));
  });

  it("#5925: still moves when the sender can't be reached as the computer is removed", async () => {
    const sender = senderStub();
    const { items, launch } = phone();
    const computer = launch();
    const home = computer("engine-home");
    const office = computer("engine-office");
    home.push.connected();
    office.push.connected();
    await vi.waitFor(() => expect(office.taken).toEqual([{ address: "address-1" }]));

    sender.down = true;
    home.away();
    home.push.renew();
    await vi.waitFor(() => expect(sender.tries).toBe(2));
    expect(items.size).toBe(0);
    sender.down = false;

    const next = launch()("engine-office");
    next.push.connected();
    await vi.waitFor(() => expect(next.taken).toEqual([{ address: "address-2" }]));
    expect(sender.given).toEqual([undefined, undefined]);
  });
});
