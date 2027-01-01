// What the owner's own new device shows until they marked it (#3617), mounted on a real client of a
// real engine and the desktop host's side of the mark: the page with its code, each way it ends, the
// bots once it is marked, and the way out. Every person, device and bot is a stand-in on loopback.
import type {
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  OwnMarkCode,
  OwnMarkEnd,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, useSyncExternalStore } from "react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { botHome } from "../../../apps/desktop/src/host/other-computer.ts";
import { ownMarkHost } from "../../../apps/desktop/src/host/owner-mark.ts";
import { bot, connected, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { RETRY_FIRST_MS } from "../../engine-client/src/index.ts";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (each: Instance) => boolean): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
/** The state the window is given, and what tells each part of it of a change. */
let now: ClawtrateState;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const useNow = () => useSyncExternalStore(listen, () => now);
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => bridge,
  useClawtrateState: () => useNow(),
}));
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
const { UnclaimedCover, useMarkCode, useUnclaimed } = await import("../src/setup/Unclaimed.tsx");

// The page reads where the keyboard is; no page here, so nothing is focused.
const had = { document: "document" in globalThis, frame: "requestAnimationFrame" in globalThis };
const world = globalThis as { document?: unknown; requestAnimationFrame?: unknown };
beforeAll(() => {
  if (!had.document) world.document = { body: {}, activeElement: null };
  if (!had.frame) world.requestAnimationFrame = (fn: () => void) => setImmediate(fn);
});
afterAll(() => {
  if (!had.document) delete world.document;
  if (!had.frame) delete world.requestAnimationFrame;
});

let tree: Renderer | null = null;
let sent: BridgeCommand[] = [];
/** Where in the window the page is drawn. */
let place = "main";
/** What the window drew, each time it changed. */
let drawn: string[] = [];
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  [tree, sent, drawn, place] = [null, [], [], "main"];
});

/** The app's window as far as it goes here: the page, else its bots by name. */
function Window() {
  const state = useNow();
  const page = useUnclaimed(state);
  const mark = useMarkCode(state.connection, page);
  const shows = page ? "page" : `bots: ${state.bots.map((each) => each.name).join(", ")}`;
  if (drawn.at(-1) !== shows) drawn.push(shows);
  // The window's width decides where the page is drawn (`Shell.tsx`): there it is mounted anew.
  return page ? createElement(UnclaimedCover, { key: place, code: mark }) : shows;
}
const textOf = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(textOf).join(" ");
const text = () => textOf(tree!.root).replace(/\s+/g, " ");
const button = (label: string) => {
  const found = tree!.root.findAll((each) => each.type === "button" && textOf(each) === label)[0];
  if (!found) throw new Error(`no ${label} in: ${text()}`);
  return found;
};
const press = (label: string) => act(async () => (button(label).props.onClick as () => void)());
const waitFor = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check);
  });
const code = () => /[A-Z2-7]{4} [A-Z2-7]{4}/.exec(text())?.[0];

/** The app on another Mac, on `client`'s engine, as the desktop host gives it its state. */
async function show(
  device: Peer,
  id: string,
  answers: Record<string, () => unknown> = {},
  /** The engine is this Mac's own background one, which the app joined. */
  background = false,
) {
  const { client } = device;
  const shown = (): ClawtrateState => ({
    ...client.state,
    ...(background && {
      botHomes: [
        {
          ...botHome("background", "This Mac", "code", true, client.state),
          thisMac: true as const,
        },
      ],
    }),
    connection: {
      ...client.state.connection,
      ...(background
        ? { computer: "this Mac", gatewayName: "Studio.local" }
        : {
            otherComputer: { name: "Studio", host: "studio:4790", current: true, here: "this Mac" },
          }),
    },
  });
  now = shown();
  const stop = client.store.subscribe(() => {
    now = shown();
    void act(() => tell());
  });
  const mark = ownMarkHost(() => ({ client, self: id }));
  const always = () => true;
  bridge = {
    info: {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (answers[command.type]) return answers[command.type]!();
      if (command.type === "ownMark") return mark.read(always);
      if (command.type === "ownMarkCode") return mark.code(always);
      if (command.type === "ownMarkEnd") return mark.ended(command.id);
      if (command.type === "otherComputerForget") {
        await client.call("device.revoke", { deviceId: id });
        return { state: "removed" };
      }
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(createElement(Window));
  });
  return stop;
}

/** An engine with one bot, its owner's own app, and with `team` a second person on it. */
async function shared(team: boolean, linux = false) {
  const { address } = await engine([], {
    people: true,
    ...(linux && { control: { platform: "linux" } }),
  });
  const owner = await peer(address);
  await bot(owner, "Ada");
  if (team) {
    const invite = { name: "Noor", role: "member" };
    const made = (await owner.client.call("person.invite", invite)) as { code: string };
    await connected(
      (await peer(address, { pair: { code: made.code, name: "Noor's Mac" } })).client,
    );
  }
  const join = async (drop: (frame: Record<string, unknown>) => boolean = () => false) => {
    const plain = (await owner.client.call("device.code.create", {})) as { code: string };
    const laptop = await peer(address, { pair: { code: plain.code, name: "Laptop" }, drop });
    await connected(laptop.client);
    const devices = (await owner.client.read("devices.list", {})) as { id: string; name: string }[];
    return { laptop, id: devices.find(({ name }) => name === "Laptop")!.id };
  };
  return { address, owner, join };
}

it("#3617: the owner's own new device shows its code in place of the bots, and turns into the app by itself once it is marked", async () => {
  const { owner, join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id);
  await waitFor(() => expect(code()).toBeDefined());
  expect(text()).toContain("This Mac has joined Studio");
  expect(text()).toContain("It shows your bots once it's marked as yours.");
  expect(text()).toContain(
    "On Studio, open Clawtrate, go to Settings › Computers and open that computer's page. Under Paired devices, press This is mine for Laptop and type this code.",
  );
  // The app's list of computers says so too, for New bot, whichever computer is in use.
  const listed = () => botHome("studio", "Studio", "code", false, laptop.client.state).cantMakeBots;
  expect(listed()).toBe(true);
  // One code, asked for once.
  expect(sent.map(({ type }) => type)).toEqual(["ownMarkCode", "ownMarkEnd"]);

  await owner.client.call("device.owner.set", {
    deviceId: id,
    ownerDevice: true,
    code: code()!.replace(" ", ""),
  });
  // The page says that it was marked, and nothing that no longer holds or is of use.
  await waitFor(() => expect(text()).toContain("Studio now knows this Mac is yours."));
  expect(text()).toContain("This Mac has joined Studio");
  expect(text()).not.toContain("It shows your bots once");
  expect(tree!.root.findAll(({ type }) => type === "button")).toHaveLength(0);
  await until(laptop.client, (state) => state.connection.status !== "connected");
  await act(async () => {
    laptop.clock.advance(RETRY_FIRST_MS);
    await until(laptop.client, (state) => state.connection.scopes.length > 0);
    await until(laptop.client, (state) => state.bots.length > 0);
  });
  expect(listed()).toBeUndefined();
  // Nothing between the page and the bots, no press and no second code.
  expect(drawn).toEqual(["page", "bots: Ada"]);
  expect(sent.map(({ type }) => type)).toEqual(["ownMarkCode", "ownMarkEnd"]);
  stop();
});

it("#3617: on this Mac's own background engine the page says this Mac, and names it for the code as the network does", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id, {}, true);
  await waitFor(() => expect(code()).toBeDefined());
  expect(text()).toContain("This app has joined this Mac");
  expect(text()).toContain("On Studio, open Clawtrate, go to Settings › Computers");
  stop();
});

it("#3617: a device marked as its connection drops, before it hears so, comes up with its bots", async () => {
  const { owner, join } = await shared(true);
  const lost: unknown[] = [];
  const { laptop, id } = await join(
    (frame) => frame.t === "device.mark.ended" && lost.push(frame.end) > 0,
  );
  const stop = await show(laptop, id);
  await waitFor(() => expect(code()).toBeDefined());
  await owner.client.call("device.owner.set", {
    deviceId: id,
    ownerDevice: true,
    code: code()!.replace(" ", ""),
  });
  // The engine closes the connection of a device it marked.
  await act(async () => {
    await until(laptop.client, (state) => state.connection.status !== "connected");
  });
  expect(lost).toEqual(["marked"]);
  expect(text()).toContain(
    "The connection to Studio was lost. Once it's back, a new code comes by itself.",
  );
  expect(text()).not.toContain("Get a new code");
  await act(async () => {
    laptop.clock.advance(RETRY_FIRST_MS);
    await until(laptop.client, (state) => state.bots.length > 0);
  });
  expect(drawn).toEqual(["page", "bots: Ada"]);
  expect(sent.filter(({ type }) => type === "ownMarkCode")).toHaveLength(1);
  stop();
});

it("#3617: after a dropped connection a new code comes by itself, and the page drawn elsewhere keeps it", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id);
  await waitFor(() => expect(code()).toBeDefined());
  const [first, asks] = [code(), () => sent.filter(({ type }) => type === "ownMarkCode").length];
  // The window crosses to phone width.
  await act(async () => {
    place = "rail";
    now = { ...now };
    tell();
  });
  expect(code()).toBe(first);
  expect(asks()).toBe(1);
  await act(async () => {
    laptop.sockets.at(-1)!.socket.terminate();
    await until(laptop.client, (state) => state.connection.status !== "connected");
  });
  expect(text()).toContain("Once it's back, a new code comes by itself.");
  await act(async () => {
    laptop.clock.advance(RETRY_FIRST_MS);
    await until(laptop.client, (state) => state.connection.hello === 2);
  });
  await waitFor(() => expect(code()).toBeDefined());
  expect(code()).not.toBe(first);
  expect(asks()).toBe(2);
  stop();
});

it("#3617: with one person on the engine a new device shows the bots at once, and never the page", async () => {
  const { join } = await shared(false);
  const { laptop, id } = await join();
  await until(laptop.client, (state) => state.bots.length > 0);
  const stop = await show(laptop, id);
  laptop.sockets.at(-1)!.socket.terminate();
  await until(laptop.client, (state) => state.connection.status !== "connected");
  await act(async () => {
    laptop.clock.advance(RETRY_FIRST_MS);
    await until(laptop.client, (state) => state.connection.hello === 2);
  });
  expect(drawn).toEqual(["bots: Ada"]);
  expect(sent).toEqual([]);
  stop();
});

it("#3617: the way out ends this device's own session, after the question Settings asks", async () => {
  const { owner, join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id);
  await waitFor(() => expect(code()).toBeDefined());
  await press("Remove Studio from this Mac…");
  expect(text()).toContain("Clawtrate and your bots keep running on Studio.");
  expect(sent.some(({ type }) => type === "otherComputerForget")).toBe(false);
  await press("Remove");
  await act(async () => {
    await until(laptop.client, (state) => state.connection.error?.code === "DEVICE_SESSION_ENDED");
  });
  const left = (await owner.client.read("devices.list", {})) as { name: string }[];
  expect(left.map(({ name }) => name)).toEqual(["Noor's Mac"]);
  // The window says what an ended session says: the page is gone.
  expect(drawn.at(-1)).toBe("bots: ");
  stop();
});

const made = (id: string, more: object = {}) =>
  ({
    kind: "made",
    id,
    code: "ABCD2345",
    expiresAt: new Date(2026, 0, 1, 13, 35).getTime(),
    by: "terminal",
    command: null,
    opens: false,
    ...more,
  }) as OwnMarkCode;

it("#3617: a code that ended gets a new one with its button alone, one at a time", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  const ends: ((end: OwnMarkEnd) => void)[] = [];
  const stop = await show(laptop, id, {
    ownMarkCode: () => made(`code-${ends.length + 1}`),
    ownMarkEnd: () => new Promise((resolve) => ends.push(resolve)),
  });
  const codes = () => sent.filter(({ type }) => type === "ownMarkCode").length;
  for (const [end, words] of [
    ["expired", "This code has expired."],
    ["replaced", "A newer code took this one's place."],
    ["wrong", "The code was typed wrong three times. Nothing changed."],
  ] as const) {
    const before = codes();
    expect(text()).toContain("ABCD 2345");
    await act(async () => ends.at(-1)!(end));
    expect(text()).toContain(words);
    expect(text()).not.toContain("ABCD 2345");
    expect(codes()).toBe(before);
    await press("Get a new code");
    expect(codes()).toBe(before + 1);
  }
  expect(text()).toContain("ABCD 2345");
  stop();
});

it("#9081: a joined device gets only the empty shell when the last app closes and the first reopens", async () => {
  const { address, owner, join } = await shared(true, true);
  const shells: Record<string, unknown>[] = [];
  const { laptop } = await join((frame) => {
    if (frame.t === "shell") shells.push(frame);
    return false;
  });
  const { client } = laptop;
  const empty = {
    t: "shell",
    sequence: expect.any(Number),
    bots: [],
    tasks: [],
    subscriptions: [],
    cantMakeBots: true,
    cantRunComputer: true,
    ownersAlone: true,
  };
  await waitFor(() => expect(shells).toEqual([empty]));
  const other = await peer(address);
  await connected(other.client);
  owner.client.stop();
  await bot(other, "Bea");
  await client.call("device.owner.get", {});
  expect(shells).toEqual([empty]);
  other.client.stop();
  await until(client, (state) => state.connection.noDeviceMark);
  expect(client.state.bots).toEqual([]);
  const reopened = await peer(address);
  await connected(reopened.client);
  await until(client, (state) => !state.connection.noDeviceMark);
  expect(shells).toEqual([empty, { ...empty, noDeviceMark: true }, empty]);
  expect(client.state.bots).toEqual([]);
});

it("#9081: a joined device isn't told to open an app that isn't there", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id, {
    ownMarkCode: () => ({ kind: "failed" }),
    ownMark: () => ({ kind: "none" }),
  });
  // The stand-in engine's next state would take the place of the one set here.
  stop();
  await act(async () => {
    now = { ...now, connection: { ...now.connection, noDeviceMark: true } };
    tell();
  });
  expect(text()).toContain("No device can be marked as yours on Studio yet.");
  expect(text()).not.toContain("Open Clawtrate");
});

it("#3617: where no code can be typed the page says why, and tries again only when it is pressed", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  let mark: object = { kind: "none", unread: true };
  let answer: OwnMarkCode = { kind: "failed" };
  const stop = await show(laptop, id, {
    ownMarkCode: () => answer,
    ownMark: () => mark,
    ownMarkEnd: () => new Promise(() => {}),
  });
  // The engine couldn't be asked: nothing is said of what is open there.
  expect(text()).toContain("Clawtrate couldn't get a code from Studio. Try again.");
  expect(text()).not.toContain("Open Clawtrate on Studio");
  mark = { kind: "none" };
  await press("Try again");
  expect(text()).toContain("Open Clawtrate on Studio, then get a code here.");
  mark = { kind: "not-administrator" };
  await press("Try again");
  expect(text()).toContain("Your bots' account on Studio isn't an administrator");
  mark = { kind: "unconfirmable" };
  await press("Try again");
  expect(text()).toContain("Studio doesn't ask for a password in Terminal");
  mark = { kind: "offered", by: "app" };
  await press("Try again");
  expect(text()).toContain("Clawtrate couldn't get a code from Studio. Try again.");
  // Terminal there takes it, and the owner's app isn't open.
  answer = made("code-1");
  await press("Try again");
  expect(text()).toContain("In Terminal, enter the password of Studio's administrator");
  stop();
});

it("#3617: one reached over SSH is only taken from this app: Clawtrate stays there", async () => {
  const { join } = await shared(true);
  const { laptop, id } = await join();
  const stop = await show(laptop, id);
  const kept = { id: "home-1", target: "studio", name: "Studio", current: true, revoked: false };
  await act(async () => {
    now = {
      ...now,
      connection: {
        ...now.connection,
        machine: { kept: null, list: [{ ...kept, removal: null }], run: null },
      },
    };
    tell();
  });
  await press("Remove Studio from this Mac…");
  await press("Remove");
  expect(sent.at(-1)).toEqual({ type: "otherComputerForget" });
  stop();
});
