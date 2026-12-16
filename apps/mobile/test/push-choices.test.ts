// The kinds and bots switched off on this phone (F-789, F-795): kept on it, sent with the push
// address at once and on each connection, and a deleted bot let go.

import { createStore, type ClawtrateState } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Permission, PushHost } from "../src/host/push.ts";
import { createPush } from "../src/push.ts";

afterEach(() => vi.unstubAllGlobals());

function setUp(
  settings = new Map<string, string>(),
  said: Permission = "granted",
  pushKinds = true,
) {
  vi.stubGlobal("fetch", async () => Response.json({ address: "address-1" }));
  const calls: { kind: string; payload: Record<string, unknown> }[] = [];
  const store = createStore({
    connection: { gatewayId: "engine-1", pushKinds },
    bots: [
      { id: "bot-otto", name: "Otto" },
      { id: "bot-pip", name: "Pip" },
    ],
  } as unknown as ClawtrateState);
  const shells = new Set<() => void>();
  const host: PushHost = {
    sender: "https://push.example.invalid",
    system: {
      permission: async () => said,
      ask: async () => said,
      registration: async () => ({ apnsToken: "a1b2c3", environment: "development" }),
    },
    briefs: null,
  };
  const kept = {
    get: (key: string) => settings.get(key) ?? null,
    set: settings.set.bind(settings),
  };
  const call = async (kind: string, payload: Record<string, unknown>) => {
    calls.push({ kind, payload });
    return null;
  };
  const onShell = (listener: () => void) => (shells.add(listener), () => shells.delete(listener));
  const push = createPush(host, { call, store, onShell }, kept);
  const sets = () => calls.filter(({ kind }) => kind === "device.push.set").map((c) => c.payload);
  const shell = () => shells.forEach((listener) => listener());
  return { push, store, sets, shell };
}

describe("F-789: notifications by kind on iPhone", () => {
  it("are all on until switched, and a switch sends every choice with the address at once", async () => {
    const { push, sets } = setUp();
    expect(push.choices.get()).toEqual({ offKinds: [], off: [] });
    push.connected();
    await vi.waitFor(() => expect(sets()).toEqual([{ address: "address-1" }]));

    push.setKind("finished", false);
    push.setBot("bot-pip", false);
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["finished"],
        off: ["bot-pip"],
      }),
    );
    push.setKind("routine", false);
    push.setKind("finished", true);
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["routine"],
        off: ["bot-pip"],
      }),
    );
  });

  it("are kept across a launch and sent again at its first connection", async () => {
    const settings = new Map<string, string>();
    setUp(settings).push.setKind("question", false);
    const { push, sets } = setUp(settings);
    expect(push.choices.get()).toEqual({ offKinds: ["question"], off: [] });
    push.connected();
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({ address: "address-1", offKinds: ["question"] }),
    );
  });

  it("go only to an engine whose welcome says it takes them, and to a newer one once it connects", async () => {
    const settings = new Map<string, string>();
    const first = setUp(settings);
    first.push.setKind("finished", false);
    first.push.setBot("bot-pip", false);
    const { push, store, sets } = setUp(settings, "granted", false);
    push.connected();
    // An older engine refuses a set with a key it doesn't know, so the bots still go alone.
    await vi.waitFor(() => expect(sets()).toEqual([{ address: "address-1", off: ["bot-pip"] }]));
    store.set({ ...store.get(), connection: { ...store.get().connection, pushKinds: true } });
    push.connected();
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["finished"],
        off: ["bot-pip"],
      }),
    );
  });

  it("are kept but not sent while iOS says notifications are off", async () => {
    const { push, sets } = setUp(new Map(), "denied");
    await vi.waitFor(() => expect(push.permission.get()).toBe("denied"));
    push.setKind("failed", false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(push.choices.get().offKinds).toEqual(["failed"]);
    expect(sets()).toEqual([]);
  });
});

describe("F-795: a bot's notifications switch on iPhone", () => {
  it("lets go of a bot switched off once the engine no longer lists it", () => {
    const settings = new Map<string, string>();
    const { push, store, shell } = setUp(settings);
    push.setBot("bot-otto", false);
    push.setBot("bot-pip", false);
    shell();
    expect(push.choices.get().off).toEqual(["bot-otto", "bot-pip"]);
    store.set({ ...store.get(), bots: store.get().bots.filter(({ id }) => id !== "bot-pip") });
    shell();
    expect(push.choices.get().off).toEqual(["bot-otto"]);
    expect(setUp(settings).push.choices.get().off).toEqual(["bot-otto"]);
  });
});
