// One phone paired with more than one computer (#5925). The sender keeps one push address for each
// phone, and a registration replaces the one before, so every computer is given the same address.
// The extension has one key, so "Show what bots say" goes to every computer too. A set an engine
// answers no to goes again until one is taken, so a switch says what the engine does.

import { createStore, type ClawtrateState } from "@clawtrate/core";
import { EngineRefusal } from "@clawtrate/engine-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Briefs, PushHost } from "../src/host/push.ts";
import { canStartActivity, createPush, PUSH_RETRY_MS } from "../src/push.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const KEY = { p256dh: "phone-key", auth: "phone-auth" };

/** The phone, and the sender as it keeps addresses: each registration replaces the last one. */
function phone(briefs: Briefs | null = null) {
  const sender = { registrations: 0, live: "" };
  vi.stubGlobal("fetch", async () => {
    sender.live = `address-${++sender.registrations}`;
    return Response.json({ address: sender.live });
  });
  const host: PushHost = {
    sender: "https://push.example.invalid",
    system: {
      permission: async () => "granted",
      ask: async () => "granted",
      registration: async () => ({ apnsToken: "a1b2c3", environment: "development" }),
    },
    briefs,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
  };
  const settings = new Map<string, string>();
  const kept = {
    get: (key: string) => settings.get(key) ?? null,
    set: settings.set.bind(settings),
  };
  /** A computer this phone is paired with, as each machine's runtime makes its push. */
  const computer = (engineId: string, pushOffUntil = true) => {
    const cleared = vi.fn();
    const taken: Record<string, unknown>[] = [];
    const asked: Record<string, unknown>[] = [];
    let refusals = 0;
    const store = createStore({
      connection: { gatewayId: engineId, pushKinds: true, pushOffUntil, status: "connected" },
      tasksByBot: {},
      bots: [{ id: "bot-otto", name: "Otto" }],
    } as unknown as ClawtrateState);
    const call = async (kind: string, payload: Record<string, unknown>) => {
      if (kind === "device.push.clear") cleared();
      if (kind !== "device.push.set") return null;
      asked.push(payload);
      if (refusals > 0) {
        refusals -= 1;
        throw new EngineRefusal("failed");
      }
      taken.push(payload);
      return null;
    };
    const push = createPush(
      host,
      { bot: () => undefined, call, store, onShell: () => () => {} },
      kept,
      engineId,
    );
    return {
      push,
      taken,
      asked,
      cleared,
      store,
      refuse: (times: number) => void (refusals = times),
    };
  };
  return { sender, computer };
}

it("#7632: every computer gets this phone’s end, each gets only its bots and older engines get neither", async () => {
  const { computer, sender } = phone();
  const one = computer("one");
  const two = computer("two");
  one.push.connected();
  two.push.connected();
  await vi.waitFor(() => expect(two.taken).toHaveLength(1));
  const device = Date.now() + 60_000;
  const until = device + 60_000;
  one.push.setBot("bot-otto", until);
  one.push.setDevice(device);
  const old = computer("old", false);
  old.push.setKind("failed", false);
  old.push.connected();
  await vi.waitFor(() => {
    expect(one.taken.at(-1)?.offUntil).toEqual({ device, bots: [{ id: "bot-otto", until }] });
    expect(two.taken.at(-1)?.offUntil).toEqual({ device, bots: [] });
    expect(old.taken.at(-1)).toEqual({ address: sender.live, offKinds: ["failed"] });
  });
  expect(old.asked.every((set) => !("offUntil" in set))).toBe(true);
  two.push.setDevice(false);
  await vi.waitFor(() => expect(old.cleared).toHaveBeenCalledOnce());
  two.push.setDevice(true);
  one.push.setBot("bot-otto", false);
  await vi.waitFor(() => {
    expect(one.taken.at(-1)).toEqual({ address: sender.live, off: ["bot-otto"] });
    expect(two.taken.at(-1)).toEqual({ address: sender.live });
    expect(old.taken).toHaveLength(2);
  });
});

it("#7632: a computer offline at the choice waits for its own successful set", async () => {
  const { computer } = phone();
  const one = computer("one");
  const two = computer("two");
  one.push.connected();
  two.push.connected();
  await vi.waitFor(() => expect(two.taken).toHaveLength(1));
  const status = (status: "connected" | "disconnected") =>
    two.store.update((state) => ({ ...state, connection: { ...state.connection, status } }));
  status("disconnected");
  const end = Date.now() + 60_000;
  one.push.setDevice(end);
  await vi.waitFor(() => expect(one.taken.at(-1)?.offUntil).toMatchObject({ device: end }));
  expect(two.taken).toHaveLength(1);
  expect(two.push.waiting.get()).toBe(true);
  // Also after the app was closed; a computer that took the end already doesn't wait.
  expect(computer("two").push.waiting.get()).toBe(true);
  expect(computer("one").push.waiting.get()).toBe(false);
  status("connected");
  two.refuse(1);
  two.push.connected();
  await vi.waitFor(() => expect(two.asked).toHaveLength(2));
  expect(two.push.waiting.get()).toBe(true);
  two.push.connected();
  await vi.waitFor(() => expect(two.push.waiting.get()).toBe(false));
  expect(two.taken.at(-1)?.offUntil).toMatchObject({ device: end });
  expect(computer("two").push.waiting.get()).toBe(false);
});

it("#8282: a computer that refused a pause waits for it, also once disconnected, until it takes one", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { computer } = phone();
  const one = computer("one");
  one.push.connected();
  await vi.waitFor(() => expect(one.taken).toHaveLength(1));
  one.refuse(1);
  one.push.setDevice(Date.now() + 3_600_000);
  await vi.waitFor(() => expect(one.push.waiting.get()).toBe(true));
  const status = (status: "connected" | "disconnected") =>
    one.store.update((state) => ({ ...state, connection: { ...state.connection, status } }));
  status("disconnected");
  expect(one.push.waiting.get()).toBe(true);
  await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS);
  await vi.waitFor(() => expect(one.push.waiting.get()).toBe(false));

  // The app closed before the computer said whether it took the pause.
  status("connected");
  one.refuse(1);
  one.push.setDevice(Date.now() + 7_200_000);
  expect(one.push.waiting.get()).toBe(false);
  expect(computer("one").push.waiting.get()).toBe(true);
  await vi.waitFor(() => expect(one.asked).toHaveLength(4));
  await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS);
  await vi.waitFor(() => expect(one.push.waiting.get()).toBe(false));

  // One that took the pause still holds it when a later change is refused, also after a relaunch.
  one.refuse(1);
  one.push.setKind("failed", false);
  await vi.waitFor(() => expect(one.asked).toHaveLength(6));
  expect(one.push.waiting.get()).toBe(false);
  const again = computer("one");
  again.refuse(1);
  again.push.connected();
  await vi.waitFor(() => expect(again.asked).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(0);
  expect(again.push.waiting.get()).toBe(false);
});

describe("#5925: notifications on an iPhone paired with two computers", () => {
  it("#5925: every computer is given the one address the sender keeps for this phone", async () => {
    const { sender, computer } = phone();
    const home = computer("engine-home");
    const office = computer("engine-office");
    home.push.connected();
    office.push.connected();
    await vi.waitFor(() => {
      expect(home.taken.at(-1)).toEqual({ address: sender.live });
      expect(office.taken.at(-1)).toEqual({ address: sender.live });
    });
    expect(sender.registrations).toBe(1);

    // A computer paired later, and a reconnect, register nothing new.
    const lab = computer("engine-lab");
    lab.push.connected();
    home.push.connected();
    await vi.waitFor(() => {
      expect(lab.taken.at(-1)).toEqual({ address: sender.live });
      expect(home.taken).toHaveLength(2);
    });
    expect(home.taken.at(-1)).toEqual({ address: sender.live });
    expect(sender.registrations).toBe(1);
  });

  it("#5925: Show what bots say reaches every computer, and its key goes first when turned off", async () => {
    let forgot = Promise.withResolvers<void>();
    const briefs = {
      key: vi.fn(async () => KEY),
      names: vi.fn(async (_engineId: string, _json: string) => {}),
      forgetNames: vi.fn(async (_engineId: string) => {}),
      forget: vi.fn(() => forgot.promise),
    };
    const { sender, computer } = phone(briefs);
    const home = computer("engine-home");
    const office = computer("engine-office");
    home.push.connected();
    office.push.connected();
    await vi.waitFor(() => expect(office.taken).toHaveLength(1));
    await vi.waitFor(() => expect(home.taken).toHaveLength(1));

    home.push.showWords!.set(true);
    expect(office.push.showWords!.on.get()).toBe(true);
    await vi.waitFor(() => {
      expect(home.taken.at(-1)?.key).toEqual(KEY);
      expect(office.taken.at(-1)?.key).toEqual(KEY);
    });
    expect(office.taken.at(-1)).toEqual({ address: sender.live, key: KEY });

    office.push.showWords!.set(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(home.taken.at(-1)?.key).toEqual(KEY);
    expect(office.taken.at(-1)?.key).toEqual(KEY);
    forgot.resolve();
    await vi.waitFor(() => {
      expect(home.taken.at(-1)).toEqual({ address: sender.live });
      expect(office.taken.at(-1)).toEqual({ address: sender.live });
    });
    expect(briefs.forget).toHaveBeenCalledOnce();

    // A key that couldn't be let go of on the phone still goes from every engine.
    home.push.showWords!.set(true);
    await vi.waitFor(() => expect(office.taken.at(-1)?.key).toEqual(KEY));
    forgot = Promise.withResolvers<void>();
    forgot.reject(new Error("The keychain refused."));
    home.push.showWords!.set(false);
    await vi.waitFor(() => {
      expect(home.taken.at(-1)).toEqual({ address: sender.live });
      expect(office.taken.at(-1)).toEqual({ address: sender.live });
    });
  });

  it("#5925: a choice an engine answers no to goes again, later each time, until it is taken", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sender, computer } = phone();
    const home = computer("engine-home");
    home.push.connected();
    await vi.waitFor(() => expect(home.taken).toHaveLength(1));

    home.refuse(2);
    home.push.setKind("finished", false);
    await vi.waitFor(() => expect(home.asked).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS);
    expect(home.asked).toHaveLength(3);
    expect(home.taken).toHaveLength(1);
    // The second wait is twice the first.
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS);
    expect(home.asked).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS);
    expect(home.asked).toHaveLength(4);
    expect(home.taken.at(-1)).toEqual({ address: sender.live, offKinds: ["finished"] });

    // Once taken, nothing more goes.
    await vi.advanceTimersByTimeAsync(PUSH_RETRY_MS * 8);
    expect(home.asked).toHaveLength(4);
  });
});

function widgetPhone(showWords = vi.fn((_on: boolean) => true)) {
  const items = new Map<string, string>();
  const remove = vi.fn();
  const forgetNames = vi.fn(async () => {});
  const registrations: Record<string, string>[] = [];
  vi.stubGlobal("fetch", async (_url: string, request: RequestInit) => {
    const registration = JSON.parse(String(request.body));
    registrations.push(registration);
    return Response.json({ address: registration.for ?? "alerts" });
  });
  const store = createStore({
    connection: { gatewayId: "garden", status: "connected" },
    bots: [],
  } as unknown as ClawtrateState);
  const call = vi.fn(async (_kind: string, _payload: Record<string, unknown>) => null);
  const addListener = vi.fn<NonNullable<PushHost["widgets"]>["addListener"]>(() => ({
    remove,
  }));
  const widgetPush = vi.fn(async () => {});
  const host: PushHost = {
    sender: "https://push.example.invalid",
    system: {
      permission: async () => "granted",
      ask: async () => "granted",
      registration: async (apnsToken = "a1") => ({ apnsToken, environment: "development" }),
    },
    keychain: {
      get: async (key) => items.get(key) ?? null,
      set: async (key, value) => void items.set(key, value),
      delete: async (key) => void items.delete(key),
    },
    briefs: {
      key: async () => KEY,
      names: async () => {},
      forgetNames,
      forget: async () => {},
    },
    widgets: {
      showWords,
      addListener,
      widgetPush,
      widgetToken: async () => "b2",
    },
  };
  const push = createPush(
    host,
    { bot: () => undefined, call, store, onShell: () => () => {} },
    { get: () => "on", set: () => {} },
    "garden",
  );
  const emit = addListener.mock.calls[0]![1];
  return { push, emit, registrations, store, call, host, widgetPush, remove, forgetNames };
}

it("#7457: unreadable widget settings retry on another computer and foreground until saved", () => {
  const show = vi
    .fn((_on: boolean) => true)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false);
  const { push, host, store, call } = widgetPhone(show);
  const other = createPush(
    host,
    { bot: () => undefined, call, store, onShell: () => () => {} },
    { get: () => null, set: () => {} },
    "office",
  );
  expect(show.mock.calls).toEqual([[true], [true]]);
  push.foreground(false);
  expect(show).toHaveBeenCalledTimes(2);
  other.foreground(true);
  push.foreground(true);
  expect(show.mock.calls).toEqual([[true], [true], [true]]);
});

it("#7457: an unconfirmed widget change leaves the saved choice and brief key alone", () => {
  const { push, host } = widgetPhone();
  const forget = vi.spyOn(host.briefs!, "forget");
  vi.mocked(host.widgets!.showWords).mockReturnValueOnce(false);
  expect(() => push.showWords!.set(false)).toThrow();
  expect(push.showWords!.on.get()).toBe(true);
  expect(forget).not.toHaveBeenCalled();
});

it("#7457: widgets get the saved choice and each change immediately, even offline", () => {
  const { push, host, store } = widgetPhone();
  const show = host.widgets!.showWords;
  expect(show).toHaveBeenCalledWith(true);
  store.get().connection.status = "disconnected";
  push.showWords!.set(false);
  expect(show).toHaveBeenLastCalledWith(false);
  push.showWords!.set(true);
  expect(show).toHaveBeenLastCalledWith(true);
  expect(push.showWords!.widgets).toBe(true);
});

it("#108: registers each activity token separately and gives its turn address only to a supporting engine", async () => {
  const { push, emit, registrations, store, call, host, widgetPush } = widgetPhone();
  emit({ apnsToken: "c3" });
  push.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("device.push.set", { address: "alerts", key: KEY }),
  );
  expect(registrations).toHaveLength(1);
  Object.assign(store.get().connection, { pushWidgets: true });
  host.system.permission = async () => "denied";
  push.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("device.push.set", { key: KEY, widgets: "widgets" }),
  );
  expect(registrations).toHaveLength(2);
  host.system.permission = async () => "granted";
  Object.assign(store.get().connection, { pushActivities: true });
  push.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("device.push.set", {
      address: "alerts",
      key: KEY,
      widgets: "widgets",
      activityStart: "activity-start",
    }),
  );
  expect(widgetPush).toHaveBeenLastCalledWith(
    "garden",
    JSON.stringify({ sender: host.sender, address: "widgets" }),
  );
  emit({ engineId: "other", turnId: "wrong", apnsToken: "de" });
  emit({ engineId: "garden", turnId: "one", apnsToken: "d4" });
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith("device.activity.set", {
      turnId: "one",
      address: "activity",
    }),
  );
  expect(registrations).toEqual([
    { apnsToken: "a1", environment: "development" },
    { apnsToken: "b2", environment: "development", for: "widgets" },
    { apnsToken: "c3", environment: "development", for: "activity-start" },
    { apnsToken: "d4", environment: "development", for: "activity" },
  ]);
  push.showWords!.set(false);
  await vi.waitFor(() => expect(widgetPush).toHaveBeenLastCalledWith("garden", null));
  expect(call).toHaveBeenLastCalledWith("device.push.set", {
    address: "alerts",
    activityStart: "activity-start",
  });
});

it("#7632: with notifications off on this iPhone, widgets stay current with no alert or new Live Activity", async () => {
  const { push, emit, store, call } = widgetPhone();
  Object.assign(store.get().connection, { pushActivities: true, pushWidgets: true });
  emit({ apnsToken: "c3" });
  push.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenLastCalledWith("device.push.set", {
      address: "alerts",
      key: KEY,
      widgets: "widgets",
      activityStart: "activity-start",
    }),
  );
  push.setDevice(false);
  await vi.waitFor(() =>
    expect(call).toHaveBeenLastCalledWith("device.push.set", { key: KEY, widgets: "widgets" }),
  );
});

it("#108: a reconnect and duplicate token events share an in-flight turn registration", async () => {
  const { push, emit, registrations, store, call, host } = widgetPhone();
  Object.assign(store.get().connection, { pushActivities: true });
  const pending = Promise.withResolvers<void>();
  const register = host.system.registration;
  host.system.registration = async (token) => {
    if (token === "d4") await pending.promise;
    return register(token);
  };
  const event = { engineId: "garden", turnId: "one", apnsToken: "d4" };
  emit(event);
  emit(event);
  push.connected();
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  pending.resolve();
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect(registrations.filter((item) => item.for === "activity")).toHaveLength(1);
});

it("#8394: notifications switched off end at once, also when the widgets' key can't be read", async () => {
  const { push, store, call, host } = widgetPhone();
  Object.assign(store.get().connection, { pushWidgets: true });
  push.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenLastCalledWith(
      "device.push.set",
      expect.objectContaining({ address: "alerts" }),
    ),
  );
  host.briefs!.key = async () => {
    throw new Error("The key can't be read.");
  };
  push.setDevice(false);
  await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith("device.push.clear", {}));
  push.stop();
});

it("#8394: after the last computer is forgotten, alerts move to a new address without waiting for the widgets", async () => {
  const { push, registrations, store, host } = widgetPhone();
  Object.assign(store.get().connection, { pushWidgets: true });
  push.connected();
  await vi.waitFor(() => expect(registrations).toHaveLength(2));
  host.widgets!.widgetToken = () => new Promise(() => {});
  const register = host.system.registration;
  host.system.registration = (token) => (token ? new Promise(() => {}) : register());
  store.get().connection.status = "disconnected";
  push.forget("garden");
  push.renew();
  await vi.waitFor(() => expect(registrations).toHaveLength(3));
  expect(registrations[2]).not.toHaveProperty("for");
});

it("#108: forgetting the last unreachable computer rotates widget and activity-start addresses without alerts", async () => {
  const { push, emit, registrations, store, call, host } = widgetPhone();
  host.system.permission = async () => "denied";
  emit({ apnsToken: "c3" });
  Object.assign(store.get().connection, { pushActivities: true, pushWidgets: true });
  push.connected();
  await vi.waitFor(() =>
    expect(call.mock.calls.map(([kind]) => kind)).toEqual(["device.push.clear", "device.push.set"]),
  );
  store.get().connection.status = "disconnected";
  push.forget("garden");
  push.renew();
  await vi.waitFor(() => expect(registrations).toHaveLength(4));
  expect(registrations.slice(2)).toEqual(
    expect.arrayContaining([
      { apnsToken: "b2", environment: "development", for: "widgets" },
      { apnsToken: "c3", environment: "development", for: "activity-start" },
    ]),
  );
  expect(call).toHaveBeenCalledTimes(2);
});

it("#108: replacing a pairing detaches its token listener and keeps shared names", async () => {
  const { push, remove, forgetNames, call } = widgetPhone();
  push.stop();
  push.connected();
  await vi.waitFor(() => expect(push.permission.get()).toBe("granted"));
  expect(remove).toHaveBeenCalledOnce();
  expect(forgetNames).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

it("#108: a computer paired after the start token arrived gets its current address", async () => {
  const { host, emit, store } = widgetPhone();
  emit({ apnsToken: "b1" });
  emit({ apnsToken: "c3" });
  const call = vi.fn(async () => null);
  Object.assign(store.get().connection, { gatewayId: "second", pushActivities: true });
  const other = createPush(
    host,
    { bot: () => undefined, call, store, onShell: () => () => {} },
    { get: () => "on", set: () => {} },
    "second",
  );
  other.connected();
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "device.push.set",
      expect.objectContaining({ activityStart: "activity-start" }),
    ),
  );
});

it("#108: paused phones, muted bots and quiet hours prevent local starts", () => {
  const now = new Date(2026, 1, 1, 12).getTime();
  const end = now + 60_000;
  const choices = {
    offKinds: [],
    off: [],
    quiet: { on: false, from: { hour: 11, minute: 0 }, to: { hour: 13, minute: 0 } },
  };
  expect(canStartActivity(true, choices, "fern", now)).toBe(true);
  expect(canStartActivity(end, choices, "fern", now)).toBe(false);
  expect(canStartActivity(true, { ...choices, off: ["fern"] }, "fern", now)).toBe(false);
  expect(
    canStartActivity(true, { ...choices, bots: [{ id: "fern", until: end }] }, "fern", now),
  ).toBe(false);
  expect(
    canStartActivity(true, { ...choices, quiet: { ...choices.quiet, on: true } }, "fern", now),
  ).toBe(false);
});
