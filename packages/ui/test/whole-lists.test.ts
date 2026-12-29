// What waits for a bot or chat that isn't listed goes only by the engine's own whole list (#7817):
// however many there are, and never by a saved list, one of an earlier connection, or the empty one
// of a device that waits to be marked. A restart is a fresh copy of the modules on the same storage.
// Every name is made up.
import {
  emptyActivity,
  initialState,
  MAX_BOTS,
  MAX_LISTED_TASKS,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { RETRY_FIRST_MS } from "../../engine-client/src/index.ts";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { followGoneChats } from "../src/gone-chats.ts";
import { unheldLine } from "../src/search/rules.ts";
import { followUnsent, holdFiles } from "../src/unsent-here.ts";
import { act, create, setUpRailWorld, storage } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
  // As a browser's lists what it keeps.
  Object.defineProperties(localStorage, {
    length: { get: () => storage.size },
    key: { value: (at: number) => [...storage.keys()][at] ?? null },
  });
});

let end = async () => {};
beforeEach(() => storage.clear());
afterEach(async () => {
  await end();
  end = async () => {};
});

const READ = { gatewayId: "e1", target: 1, connectedAt: 9 };
const EARLIER = { ...READ, connectedAt: 8 };
const OFFERS = "clawtrate.setup-offers:gateway:e1";
const page = (engineId: string, botId: string) =>
  `clawtrate.draft.engine:${engineId}|knowledge:${botId}`;
/** Words typed in a bot's Settings and not saved. */
const type = (engineId: string, botId: string) =>
  storage.set(page(engineId, botId), '{"text":"Bed 3"}');
const keeps = (engineId: string, botId: string) => storage.has(page(engineId, botId));

/** `count` bots, "bot-0" and on, as the engine lists them now, or as `more` changes that. */
function lists(
  count: number,
  { connection, discovery, ...more }: Record<string, unknown> = {},
): ClawtrateState {
  const bots = Array.from({ length: count }, (_, at) => ({
    ...{ id: `bot-${at}`, name: `Bot ${at}`, emoji: null, avatarUrl: null, theme: null },
    ...{ model: null, isDefault: false, createdAt: 5 },
  }));
  return {
    ...initialState,
    ...{ transcripts: {}, activity: emptyActivity, bots },
    tasksByBot: Object.fromEntries(bots.map(({ id }) => [id, []])),
    connection: {
      ...{ ...initialState.connection, ...READ, status: "connected", hello: 1, engine: true },
      ...{ gatewayUrl: "ws://engine.example/ws", serverVersion: "1.5.0", computer: "this Mac" },
      ...{ scopes: ["read", "operate", "manage"], canOperate: true, canManage: true },
      ...(connection as object),
    },
    discovery: {
      ...{ ...initialState.discovery, status: "ready", partial: false },
      ...{ tasksRead: READ, botsRead: READ },
      ...(discovery as object),
    },
    ...more,
  } as unknown as ClawtrateState;
}

/** The app started, with its window on `first`. */
async function start(first: ClawtrateState) {
  await end();
  vi.resetModules();
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Shell } = await import("../src/Shell.tsx");
  let now = first;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const bridge = {
    send: async () => {},
    invoke: () => new Promise(() => {}),
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
  } as unknown as ClawtrateBridge;
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(draw(), { createNodeMock: () => null })));
  end = () => act(async () => tree.unmount());
  return (next: ClawtrateState) =>
    act(async () => {
      now = next;
      for (const listener of listeners) listener(now);
      tree.update(draw());
    });
}

it("#7817: with 33 bots, what waits for one deleted elsewhere goes as the app starts, and the last one listed keeps its own", async () => {
  const last = `bot-${MAX_BOTS}`;
  for (const botId of ["moss", last]) type("e1", botId);
  const offer = { job: "digest", made: 5 };
  storage.set(
    OFFERS,
    JSON.stringify([
      { ...offer, bot: "moss" },
      { ...offer, bot: last },
    ]),
  );
  await start(lists(MAX_BOTS + 1));
  expect([keeps("e1", "moss"), keeps("e1", last)]).toEqual([false, true]);
  expect(JSON.parse(storage.get(OFFERS)!)).toEqual([{ ...offer, bot: last }]);
});

it("#7817: a list that isn't the engine's own whole one takes nothing along, and the whole one after it does", async () => {
  const saved = { at: 1, tasks: [], url: "ws://engine.example/ws", engineId: "e1" };
  const unread = { tasksRead: null, botsRead: null };
  const others: [string, ClawtrateState][] = [
    // A saved view holds at most 200 bots.
    ["saved", lists(200, { connection: { saved }, discovery: unread })],
    ["an earlier connection's", lists(2, { discovery: { tasksRead: EARLIER, botsRead: EARLIER } })],
    ["cut", lists(MAX_BOTS + 1, { discovery: { partial: true } })],
    ["away", lists(2, { connection: { status: "reconnecting" } })],
  ];
  for (const [name, state] of others) {
    storage.clear();
    type("e1", "moss");
    const offers = JSON.stringify([{ bot: "moss", job: "digest" }]);
    storage.set(OFFERS, offers);
    const show = await start(state);
    expect([name, keeps("e1", "moss"), storage.get(OFFERS)]).toEqual([name, true, offers]);
    await show(lists(MAX_BOTS + 1));
    expect([name, keeps("e1", "moss"), storage.get(OFFERS)]).toEqual([name, false, undefined]);
  }
});

it("#7817: one of 32 bots deleted here keeps its words while Undo can bring it back, until the next start", async () => {
  const load = async () => {
    vi.resetModules();
    const { allBotsListed } = await import("../src/whole-lists.ts");
    const { endGone, forgetBotLater } = await import("../src/bots/forget-typed.ts");
    const read = (state: ClawtrateState) => endGone("e1", state.bots, allBotsListed(state));
    return { read, forgetBotLater };
  };
  const full = lists(MAX_BOTS);
  const less = lists(MAX_BOTS - 1);
  const gone = `bot-${MAX_BOTS - 1}`;
  type("e1", gone);
  const now = await load();
  now.read(full);
  now.forgetBotLater("e1", gone, []);
  now.read(less);
  expect(keeps("e1", gone)).toBe(true);
  // Brought back, it has them after a restart too.
  (await load()).read(full);
  expect(keeps("e1", gone)).toBe(true);
  (await load()).read(less);
  expect(keeps("e1", gone)).toBe(false);
});

it("#7817: a device that waits to be marked is shown no bot, and keeps what was typed for them until it is", async () => {
  const { address } = await engine([], { people: true });
  const owner = await peer(address);
  const ada = await bot(owner, "Ada");
  const invite = { name: "Noor", role: "member" };
  const noors = (await owner.client.call("person.invite", invite)) as { code: string };
  await connected((await peer(address, { pair: { code: noors.code, name: "Noor's Mac" } })).client);
  const engineId = owner.client.state.connection.gatewayId!;
  // Typed before the owner removed this device. It joins again with a code.
  for (const botId of [ada, "moss"]) type(engineId, botId);
  const plain = (await owner.client.call("device.code.create", {})) as { code: string };
  const laptop = await peer(address, { pair: { code: plain.code, name: "Laptop" } });
  await until(laptop.client, (state) => state.discovery.botsRead != null);

  vi.resetModules();
  const { allBotsListed, allChatsListed } = await import("../src/whole-lists.ts");
  const { endGone } = await import("../src/bots/forget-typed.ts");
  const look = () => {
    const { state } = laptop.client;
    endGone(engineId, state.bots, allBotsListed(state));
    return [
      state.bots.length,
      allChatsListed(state),
      keeps(engineId, ada),
      keeps(engineId, "moss"),
    ];
  };
  expect(look()).toEqual([0, false, true, true]);

  const devices = (await owner.client.read("devices.list", {})) as { id: string; name: string }[];
  const deviceId = devices.find(({ name }) => name === "Laptop")!.id;
  const { code } = (await laptop.client.call("device.owner.ask", {})) as { code: string };
  await owner.client.call("device.owner.set", { deviceId, ownerDevice: true, code });
  await until(laptop.client, (state) => state.connection.status !== "connected");
  laptop.clock.advance(RETRY_FIRST_MS);
  await until(laptop.client, (state) => state.bots.length > 0);
  expect(look()).toEqual([1, true, true, false]);
});

it("#7817: with 501 chats, what waits for one deleted elsewhere holds nothing back, and still does while the list isn't whole", async () => {
  const told: (boolean | number)[] = [];
  const stop = followUnsent((holds) => told.push(holds));
  const chats = Array.from({ length: MAX_LISTED_TASKS + 1 }, (_, at) => `chat-${at}`);
  const home = (keys: string[], more: object = {}) => ({
    ...{ id: "h1", name: "Studio", current: true, connected: true, tasksRead: true },
    ...{ gatewayId: "e1", bots: [{ id: "ivy" }], ...more },
    tasksByBot: { ivy: keys.map((key) => ({ key })) },
  });
  const look = (state: object) => {
    followGoneChats(state as ClawtrateState, () => new Promise(() => {}))();
    return told.at(-1);
  };
  const homes = (...listed: Parameters<typeof home>) =>
    look({ ...initialState, botHomes: [home(...listed)] });
  const draft = "engine:e1|beds";
  holdFiles(draft, 1);
  expect(homes([...chats, "beds"])).toBe(true);
  expect(homes(chats, { connected: false })).toBe(true);
  expect(homes(chats, { tasksRead: undefined })).toBe(true);
  // This device joined again and waits to be marked there.
  expect(homes([], { bots: [], cantMakeBots: true })).toBe(true);
  expect(homes(chats)).toBe(false);
  // The same where the window has one engine and no list of computers.
  const alone = (keys: string[], more: Record<string, unknown> = {}) =>
    look({ ...lists(1, more), tasksByBot: { "bot-0": keys.map((key) => ({ key })) } });
  expect(alone([...chats, "beds"])).toBe(true);
  expect(alone(chats, { discovery: { tasksRead: EARLIER } })).toBe(true);
  expect(alone([], { connection: { scopes: [] } })).toBe(true);
  expect(alone(chats)).toBe(false);
  holdFiles(draft, 0);
  stop();
});

it("#7817: Search names no limit for the task list", () => {
  expect(unheldLine({ tasksByBot: {} }, "beds", false)).toBe(
    "This task isn't in this device's task list.",
  );
});
