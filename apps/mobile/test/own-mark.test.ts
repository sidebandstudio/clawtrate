// Mark this iPhone as yours (#4146), on the engine's own test server in this process: stand-ins
// for `sudo`'s answer there and for the administrator's Terminal, the owner's app as a client of its
// own, and this iPhone on the phone's own engine client.
import { randomUUID } from "node:crypto";
import { AttachmentStore, createStore, initialState, type ClawtrateState } from "@clawtrate/core";
import {
  createEngineClient,
  EngineRefusal,
  OutcomeUnknownError,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  MARK_CODE_TTL_MS,
  type MarkTalk,
  type TerminalWay,
} from "../../../packages/engine/src/devices/mark.ts";
import { SUDO_KEEP_MS } from "../../../packages/engine/src/devices/sudo-check.ts";
import { testRecord } from "../../../packages/engine/test/helpers.ts";
import { manualClock, SECRET, serve } from "../../../packages/engine/test/socket.ts";
import { OwnMarkSheet } from "../src/components/OwnMarkSheet.tsx";
import { engineClient } from "../src/engine.ts";
import {
  ownMark,
  ownMarkView,
  sayMarks,
  type MarkEngine,
  type OwnMarkState,
} from "../src/own-mark.ts";
import type { Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

/** What went on the clipboard. */
const copied = vi.hoisted(() => [] as string[]);
const WINDOW = vi.hoisted(() => ({ fontScale: 1, width: 390, height: 844 }));

vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  TextInput: "TextInput",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Modal: "Modal",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: () => {},
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  useWindowDimensions: () => WINDOW,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => !!copied.push(text),
}));
// What Copy loads may reach the app's runtime, whose iOS host doesn't load in Node.
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const PROGRAM = "/opt/clawtrate/bin/clawtrate-engine";
const THERE = "Studio";

const OFFERED = {
  title: "Mark this iPhone as yours",
  line: "Then bots there know it's you, for example when you ask about your other computers.",
  button: {
    label: "Mark as yours",
    spoken: "Mark this iPhone as yours",
    busy: false,
    press: "makeCode",
  },
  failed: null,
};
const MINE = {
  title: "This iPhone",
  line: "Yours",
  button: { label: "Not mine", spoken: "Not mine", busy: false, press: "drop" },
  failed: null,
};
/** Under the command, where the owner's app is open there too. */
const OR_IN_APP =
  "Or, in Clawtrate on Studio: open that computer's page in Settings › Computers and press This is mine for iPhone.";
const NEW_CODE = {
  label: "Get a new code",
  spoken: "Get a new code",
  busy: false,
  press: "makeCode",
};

function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
): Promise<T> {
  return new Promise((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

const fieldsOf = (value: unknown) => value as Record<string, unknown>;
const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;

/**
 * Studio, the computer the bots live on, with `sudo` there answering `terminal` and the owner's app
 * open; this iPhone paired with it and connected on the phone's own client.
 */
async function computer({
  terminal = "yes",
  program = PROGRAM,
  administrator,
}: { terminal?: string; program?: string | null; administrator?: boolean } = {}) {
  const clock = manualClock();
  const way = { terminal };
  const server = await serve(testRecord(), {
    clock,
    computer: { host: THERE, os: "darwin", arch: "arm64" },
    markTerminal: async () => {
      if (way.terminal === "throws") throw new Error("sudo is gone");
      return way.terminal as TerminalWay;
    },
    ...(program !== null && { markProgram: program }),
    ...(administrator !== undefined && { markAdministrator: async () => administrator }),
  });
  const address = `ws://127.0.0.1:${server.port}/ws`;
  const owner = createEngineClient({ open, credential: SECRET, reconnect: false });
  onTestFinished(() => owner.stop());
  await owner.connect({ url: address });
  await until(owner.store, (state) => state.connection.status === "connected");
  const pair = async (name: string) => {
    const { code } = (await owner.call("device.code.create", { host: null })) as { code: string };
    let device: PairedDevice | undefined;
    const client = createEngineClient({
      open,
      reconnect: false,
      pair: { code, name },
      onPaired: (paired) => (device = paired),
    });
    onTestFinished(() => client.stop());
    await client.connect({ url: address });
    await until(client.store, (state) => state.connection.status === "connected");
    return { client, device: device! };
  };
  const { client: pairing, device } = await pair("iPhone");
  pairing.stop();
  const sockets: WebSocket[] = [];
  const phone = engineClient(
    (url) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket as unknown as EngineSocket;
    },
    address,
    { device },
    new AttachmentStore({ newId: randomUUID }),
  );
  onTestFinished(() => phone.engine.stop());
  await phone.client.connect({ url: address });
  await until(phone.engine.store, (state) => state.connection.status === "connected");
  return {
    server,
    clock,
    way,
    owner,
    pair,
    phone: phone.engine,
    runtime: { ownMark: phone.engine, client: phone.client, redact: (text: string) => text },
    device,
    /** The phone's connection drops, and its client dials again by itself. */
    drop: () => sockets.at(-1)!.terminate(),
    /** The owner types `code` in their app there. */
    use: (code: string) =>
      owner.call("device.owner.set", { deviceId: device.id, ownerDevice: true, code }),
    /** `sudo clawtrate-engine pair --mine` there, given `lines` one after the other. */
    async terminalSays(...lines: object[]) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const talk: MarkTalk = {
        gone: new AbortController().signal,
        say: () => {},
        hear: async () => {
          const next = lines.shift();
          return next && JSON.stringify(next);
        },
        done: resolve,
      };
      server.owner.markFromTerminal(talk);
      await promise;
    },
    /** The owner's app there closes, and the engine has seen it go. */
    async closeApp() {
      owner.stop();
      await vi.waitFor(async () =>
        expect(fieldsOf(await phone.engine.call("device.owner.get", {})).app).toBe(false),
      );
    },
  };
}

/** The mark on `on`'s phone, as a computer's page holds it, counting its reads of the mark. */
function marking(phone: EngineClient, change: Partial<MarkEngine> = {}) {
  const said: string[] = [];
  const reads = { count: 0 };
  const { call = phone.call, ...rest } = change;
  const engine: MarkEngine = {
    store: phone.store,
    onMarkEnded: phone.onMarkEnded,
    onDeviceMarked: phone.onDeviceMarked,
    ...rest,
    call: (kind, payload) => {
      if (kind === "device.owner.get") reads.count++;
      return call(kind, payload);
    },
  };
  const model = ownMark(engine, (text) => said.push(text));
  onTestFinished(() => model.stop());
  const view = () => ownMarkView(model.store.get(), THERE);
  return { model, said, reads, view };
}

/** The code the sheet shows now. */
function shownCode(state: OwnMarkState) {
  const { sheet } = state;
  if (sheet === null || !("code" in sheet)) throw new Error("no code shown");
  return sheet.code.code;
}

async function drawSheet(sheet: NonNullable<ReturnType<typeof ownMarkView>["sheet"]>) {
  let drawn!: ReactTestRenderer;
  await act(async () => {
    drawn = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(OwnMarkSheet, { sheet, onPress: () => {}, onClose: () => {} }),
      ),
    );
  });
  onTestFinished(() => void act(() => drawn.unmount()));
  return drawn;
}

/** A style as drawn, its arrays and gaps folded into one. */
const flat = (style: unknown): Record<string, unknown> =>
  Object.assign({}, ...[style].flat(9).filter(Boolean));

describe("#4146: Mark this iPhone as yours on a computer's page", () => {
  it.each([
    ["sudo asks for a password there", { terminal: "yes" }, true, OFFERED],
    ["the owner's app is open there", { terminal: "no" }, true, OFFERED],
    [
      "sudo asks for none, with the owner's app closed",
      { terminal: "unconfirmable" },
      false,
      {
        ...OFFERED,
        line: "Studio doesn't ask for a password in Terminal, so it can't confirm that you're its owner. Turn the password for sudo back on there to mark a device as yours.",
        button: null,
      },
    ],
    [
      "the bots' account isn't an administrator, with the owner's app closed",
      { terminal: "yes", administrator: false },
      false,
      {
        ...OFFERED,
        line: "Your bots' account on Studio isn't an administrator, so no device can be marked as yours there.",
        button: null,
      },
    ],
    ["neither can confirm it", { terminal: "no" }, false, null],
    ["sudo's answer is one this app doesn't know", { terminal: "something-newer" }, false, null],
    ["that answer comes with the owner's app open", { terminal: "something-newer" }, true, OFFERED],
  ])("#4146: where %s, the row is as device.owner.get says", async (_, options, app, row) => {
    const at = await computer(options);
    if (!app) await at.closeApp();
    const { view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(row));
    expect(view().sheet).toBeNull();
  });

  it("#9081: open iPhone Settings follows the last app closing and reopening without losing a code", async () => {
    const connection = {
      ...initialState.connection,
      status: "connected",
      gatewayId: "gw",
    } as const;
    const store = createStore<ClawtrateState>({ ...initialState, connection });
    const call = vi.fn(async (kind: string) =>
      kind === "device.owner.ask" ? { code: "ABCD2345", app: true } : { mine: false, app: true },
    );
    const model = ownMark(
      {
        store,
        call,
        onMarkEnded: () => () => {},
        onDeviceMarked: () => () => {},
      },
      () => {},
    );
    onTestFinished(() => model.stop());
    const row = () =>
      ownMarkView(model.store.get(), THERE, store.get().connection.noDeviceMark).row;
    await vi.waitFor(() => expect(row()).toEqual(OFFERED));
    await model.makeCode();
    const sheet = model.store.get().sheet;
    expect(sheet).toMatchObject({ code: { code: "ABCD2345" } });
    store.update((state) => ({ ...state, connection: { ...connection, noDeviceMark: true } }));
    expect(row()).toMatchObject({
      line: "No device can be marked as yours on Studio yet.",
      button: null,
    });
    expect(model.store.get().sheet).toEqual(sheet);
    store.update((state) => ({ ...state, connection }));
    await vi.waitFor(() => expect(row()).toEqual(OFFERED));
    expect(call.mock.calls.filter(([kind]) => kind === "device.owner.get")).toHaveLength(2);
    expect(model.store.get().sheet).toEqual(sheet);
  });

  it("#9081: the iPhone explains a missing mark only when the engine says why", () => {
    const state: OwnMarkState = {
      connected: true,
      mark: { kind: "none" },
      pending: null,
      failed: null,
      sheet: null,
    };
    const unread = { ...state, mark: { kind: "none", unread: true } } as const;
    expect(ownMarkView(unread, THERE, true).row).toBeNull();
    expect(ownMarkView(state, THERE).row).toBeNull();
    expect(ownMarkView(state, THERE, true).row).toEqual({
      ...OFFERED,
      line: "No device can be marked as yours on Studio yet.",
      button: null,
    });
  });

  it("#4146: once marked, the row says This iPhone, Yours, with Not mine", async () => {
    const at = await computer();
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.use(code as string);
    const { view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(MINE));
  });

  it("#4146: an engine that refuses device.owner.get shows no row", async () => {
    const at = await computer();
    // The owner's own client is no device there: the engine refuses it, as one from before it does.
    const { view, reads } = marking(at.owner);
    await vi.waitFor(() => expect(reads.count).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view()).toEqual({ row: null, sheet: null });
  });

  it("#4146: Mark as yours shows a code for Terminal there with the app's own line, then Done once it is marked", async () => {
    const at = await computer();
    const { model, view, said } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    const making = model.makeCode();
    expect(view().row?.button).toEqual({
      label: "Getting a code…",
      spoken: "Getting a code…",
      busy: true,
      press: "makeCode",
    });
    await making;
    const code = shownCode(model.store.get());
    expect(view().sheet).toEqual({
      kind: "code",
      title: "Mark this iPhone as yours",
      where: "In Terminal, enter the password of Studio's administrator, then this code.",
      halves: `${code.slice(0, 4)} ${code.slice(4)}`,
      letters: [...code].join(", "),
      until: expect.stringMatching(/^Good until \d{1,2}:\d{2}/),
      run: "Run this in Terminal on Studio:",
      line: "sudo -k /opt/clawtrate/bin/clawtrate-engine pair --mine",
      orInApp: OR_IN_APP,
    });
    await at.terminalSays({ code }, { yes: true });
    await vi.waitFor(() =>
      expect(view().sheet).toEqual({
        kind: "end",
        title: "Mark this iPhone as yours",
        end: "marked",
        text: "Studio now knows this iPhone is yours.",
        failed: null,
        button: { label: "Done", spoken: "Done", busy: false, press: "close" },
      }),
    );
    await vi.waitFor(() => expect(view().row).toEqual(MINE));
    model.close();
    expect(view().sheet).toBeNull();
    expect(said).toEqual([]);
  });

  it.each([
    ["no program", null],
    ["a program Clawtrate doesn't take", "/opt/clawtrate/bin/another-program"],
  ])("#4146: with %s, the sheet says to run pair --mine with sudo there", async (_, program) => {
    const at = await computer({ program });
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    expect(view().sheet).toMatchObject({
      where: "In Terminal, enter the password of Studio's administrator, then this code.",
      run: "Clawtrate can't show the exact command for Studio. In Terminal there, run clawtrate-engine pair --mine with sudo and the engine's folder.",
      line: null,
      orInApp: OR_IN_APP,
    });
  });

  it("#4146: Copy hands over the command with plain hyphens, and the drawn one can't be selected", async () => {
    const at = await computer();
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    const drawn = await drawSheet(view().sheet!);
    const command = drawn.root.find(
      (node) => (node.type as unknown) === "Text" && node.props.testID === "own-mark-command",
    );
    // Drawn with non-breaking hyphens, which Terminal doesn't take as options.
    expect(command.children.join("")).toBe(
      "sudo \u2011k /opt/clawtrate/bin/clawtrate\u2011engine pair \u2011\u2011mine",
    );
    expect(command.props.selectable).toBeFalsy();
    const copy = drawn.root.find(
      (node) => (node.type as unknown) === "Pressable" && node.props.testID === "own-mark-copy",
    );
    await act(async () => copy.props.onPress({ nativeEvent: {} }));
    // Copy loads the clipboard's module when first pressed.
    await vi.waitFor(
      () => expect(copied).toEqual(["sudo -k /opt/clawtrate/bin/clawtrate-engine pair --mine"]),
      { timeout: 5_000 },
    );
  });

  it("#4146: at the largest text size, the command sits whole above a Copy as wide as it", async () => {
    const at = await computer();
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    WINDOW.fontScale = 3.12;
    onTestFinished(() => void (WINDOW.fontScale = 1));
    const drawn = await drawSheet(view().sheet!);
    const host = (type: string, id: string) =>
      drawn.root.find((node) => (node.type as unknown) === type && node.props.testID === id);
    const command = host("Text", "own-mark-command");
    const copy = host("Pressable", "own-mark-copy");
    const box = command.parent!.parent!;
    expect(box.type).toBe("View");
    expect(flat(box.props.style)).toMatchObject({
      flexDirection: "column",
      alignItems: "stretch",
    });
    expect(box.findAll((node) => node === command || node === copy)).toEqual([command, copy]);
    expect(flat(command.props.style).flex).toBeUndefined();
    expect(flat(copy.props.style({ pressed: false })).alignSelf).toBe("stretch");
  });

  it("#4146: with both ways open, the sheet also says the owner's app there takes the code", async () => {
    const at = await computer();
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    expect(view().sheet).toMatchObject({
      where: "In Terminal, enter the password of Studio's administrator, then this code.",
      orInApp: OR_IN_APP,
    });
    const drawnOr = async () =>
      (await drawSheet(view().sheet!)).root
        .findAll(
          (node) => (node.type as unknown) === "Text" && node.props.testID === "own-mark-or-in-app",
        )
        .map((node) => node.children.join(""));
    expect(await drawnOr()).toEqual([OR_IN_APP]);

    // With the owner's app closed there, only Terminal takes it.
    model.close();
    await at.closeApp();
    await model.makeCode();
    expect(view().sheet).toMatchObject({ run: "Run this in Terminal on Studio:", orInApp: null });
    expect(await drawnOr()).toEqual([]);
  });

  it("#4146: with only the owner's app there, the code is typed beside this iPhone's name, or for this iPhone", async () => {
    const at = await computer({ terminal: "no" });
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    expect(view().sheet).toMatchObject({
      where:
        "On Studio, open Clawtrate, go to Settings › Computers and open that computer's page. Under Paired devices, press This is mine for iPhone and type this code.",
      run: null,
      line: null,
    });
    await at.use(shownCode(model.store.get()));
    await vi.waitFor(() => expect(view().sheet).toMatchObject({ end: "marked" }));

    // An older engine leaves out what this iPhone is called there.
    const older = await computer({ terminal: "no" });
    const unnamed = marking(older.phone, {
      call: async (kind, payload) => {
        const { name: _name, ...rest } = fieldsOf(await older.phone.call(kind, payload));
        return rest;
      },
    });
    await vi.waitFor(() => expect(unnamed.view().row).toEqual(OFFERED));
    await unnamed.model.makeCode();
    expect(unnamed.view().sheet).toMatchObject({
      where:
        "On Studio, open Clawtrate, go to Settings › Computers and open that computer's page. Under Paired devices, press This is mine for this iPhone and type this code.",
    });
  });

  it("#4146: each way a code ends says so, with Get a new code, and device.owner.get is read again at each", async () => {
    const at = await computer();
    const { model, view, reads } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    /** A new code, ended by `there`, as the sheet says it. */
    const ends = async (
      there: (code: string) => Promise<unknown>,
      end: string,
      text: string,
      button: object | null = NEW_CODE,
    ) => {
      await model.makeCode();
      const before = reads.count;
      await there(shownCode(model.store.get()));
      await vi.waitFor(() =>
        expect(view().sheet).toEqual({
          kind: "end",
          title: "Mark this iPhone as yours",
          end,
          text,
          failed: null,
          button,
        }),
      );
      await vi.waitFor(() => expect(reads.count).toBeGreaterThan(before));
    };

    await ends(
      (code) => at.terminalSays({ code }, { yes: false }),
      "declined",
      "It wasn't confirmed in Terminal. Nothing changed.",
    );
    await ends(
      async (code) => {
        const wrong = code === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA";
        for (let i = 0; i < 3; i++) await expect(at.use(wrong)).rejects.toThrow();
      },
      "wrong",
      "The code was typed wrong three times. Nothing changed.",
    );
    await ends(async () => at.clock.advance(MARK_CODE_TTL_MS), "expired", "This code has expired.");
    await ends(
      () => at.phone.call("device.owner.ask", {}),
      "replaced",
      "A newer code took this one's place.",
    );
    await ends(
      async (code) => {
        // `sudo` is gone by the administrator's yes.
        at.way.terminal = "throws";
        await at.terminalSays({ code }, { yes: true });
        at.way.terminal = "yes";
      },
      "failed",
      "Studio couldn't mark this iPhone as yours. Nothing changed.",
    );
    await ends(
      () => at.owner.call("device.revoke", { deviceId: at.device.id }),
      "gone",
      "This iPhone can't be marked as yours on Studio any more.",
      null,
    );
  });

  it("#4146: Get a new code takes the last one's place quietly, and when none comes the row says to try again", async () => {
    const at = await computer();
    const { model, view } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    const first = shownCode(model.store.get());
    await model.makeCode();
    expect(shownCode(model.store.get())).not.toBe(first);
    // Gone, and nothing else is offered: no code came, and the row says so.
    await at.closeApp();
    at.way.terminal = "no";
    at.clock.advance(SUDO_KEEP_MS);
    model.close();
    await model.makeCode();
    expect(view().row).toEqual({
      ...OFFERED,
      failed: "Clawtrate couldn't get a code from Studio. Try again.",
    });
  });

  it("#4146: when no code comes, device.owner.get is read again, and a mark meanwhile says so instead", async () => {
    const at = await computer();
    // How its last request ended wasn't heard here.
    const { model, view, reads } = marking(at.phone, { onMarkEnded: () => () => {} });
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.use(code as string);
    const before = reads.count;
    await model.makeCode();
    expect(reads.count).toBe(before + 1);
    expect(view()).toEqual({ row: MINE, sheet: null });
  });

  it("#4146: a lost connection ends the code, Get a new code comes back with it, and a mark meanwhile shows as marked", async () => {
    const at = await computer();
    const { model, view, reads } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    const lost = {
      kind: "end",
      title: "Mark this iPhone as yours",
      end: "lost",
      text: "The connection to Studio was lost. Once it's back, get a new code.",
      failed: null,
    };
    let before = reads.count;
    at.drop();
    await vi.waitFor(() => expect(view()).toEqual({ row: null, sheet: { ...lost, button: null } }));
    await vi.waitFor(() =>
      expect(view()).toEqual({ row: OFFERED, sheet: { ...lost, button: NEW_CODE } }),
    );
    expect(reads.count).toBeGreaterThan(before);

    await model.makeCode();
    const code = shownCode(model.store.get());
    before = reads.count;
    at.drop();
    await vi.waitFor(() => expect(view().sheet).toMatchObject({ end: "lost" }));
    await at.use(code);
    await vi.waitFor(() =>
      expect(view()).toEqual({
        row: MINE,
        sheet: {
          kind: "end",
          title: "Mark this iPhone as yours",
          end: "marked",
          text: "Studio now knows this iPhone is yours.",
          failed: null,
          button: { label: "Done", spoken: "Done", busy: false, press: "close" },
        },
      }),
    );
    expect(reads.count).toBeGreaterThan(before);
  });

  it("#4146: Not mine is read aloud once done; refused or unanswered it says so, and the mark is read again", async () => {
    const at = await computer();
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.use(code as string);
    const { model, view, said } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(MINE));
    const dropping = model.drop();
    expect(view().row?.button).toEqual({
      label: "Saving…",
      spoken: "Saving…",
      busy: true,
      press: "drop",
    });
    await dropping;
    expect(said).toEqual(["This iPhone isn't marked as yours any more"]);
    expect(view().row).toEqual(OFFERED);

    const again = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.use(again.code as string);
    for (const [error, failed] of [
      [
        new EngineRefusal("not allowed"),
        "This iPhone is still marked as yours. Clawtrate couldn't change it.",
      ],
      [
        new OutcomeUnknownError(),
        "Clawtrate couldn't confirm whether this iPhone is still marked as yours.",
      ],
    ] as const) {
      const refusing = marking(at.phone, {
        call: (kind, payload) =>
          kind === "device.owner.drop" ? Promise.reject(error) : at.phone.call(kind, payload),
      });
      await vi.waitFor(() => expect(refusing.view().row).toEqual(MINE));
      const reads = refusing.reads.count;
      await refusing.model.drop();
      expect(refusing.reads.count).toBe(reads + 1);
      expect(refusing.view().row).toEqual({ ...MINE, failed });
      expect(refusing.said).toEqual([]);
    }
  });

  it("#4146: device.owner.get is read again after a reconnect, and says what changed meanwhile", async () => {
    const at = await computer();
    const { view, reads } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    const before = reads.count;
    at.drop();
    await vi.waitFor(() => expect(view().row).toBeNull());
    await at.use(code as string);
    await vi.waitFor(() => expect(view().row).toEqual(MINE));
    expect(reads.count).toBeGreaterThan(before);
  });

  it("#4146: the code reaches no log, no state kept, nothing said, and goes with its sheet", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(...args));
    onTestFinished(() => void vi.restoreAllMocks());
    const at = await computer();
    const { model, view, said } = marking(at.phone);
    await vi.waitFor(() => expect(view().row).toEqual(OFFERED));
    await model.makeCode();
    const code = shownCode(model.store.get());
    await at.terminalSays({ code }, { yes: true });
    await vi.waitFor(() => expect(view().sheet).toMatchObject({ end: "marked" }));
    await model.drop();
    model.close();
    for (const kept of [logged, said, at.phone.state, model.store.get()])
      expect(JSON.stringify(kept)).not.toContain(code);
  });
});

describe("#4146: another device marked as the owner's own", () => {
  it("#4146: is said once, by its name, with Not mine on the owner's app there, though the engine tells it again", async () => {
    const at = await computer();
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.use(code as string);
    const said: string[] = [];
    onTestFinished(sayMarks([at.runtime], (text) => said.push(text)));
    const { client: mac, device } = await at.pair("MacBook");
    const asked = fieldsOf(await mac.call("device.owner.ask", {}));
    await at.owner.call("device.owner.set", {
      deviceId: device.id,
      ownerDevice: true,
      code: asked.code,
    });
    const notice =
      "MacBook was marked as yours on Studio. If that wasn't you, press Not mine beside it under Paired devices on Studio.";
    await vi.waitFor(() => expect(said).toEqual([notice]));
    at.drop();
    await until(at.phone.store, (state) => state.connection.status !== "connected");
    await until(at.phone.store, (state) => state.connection.status === "connected");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(said).toEqual([notice]);
  });

  it("#4146: with the owner's app closed, and with no name, it says to remove it under Paired devices", async () => {
    const at = await computer();
    const { client: mac } = await at.pair("MacBook");
    await at.closeApp();
    const { code } = fieldsOf(await at.phone.call("device.owner.ask", {}));
    await at.terminalSays({ code }, { yes: true });
    const said: string[] = [];
    // An engine that no longer has the device's name sends none.
    const unnamed = {
      ...at.runtime,
      ownMark: {
        ...at.phone,
        onDeviceMarked: (listener: Parameters<EngineClient["onDeviceMarked"]>[0]) =>
          at.phone.onDeviceMarked((marked) => listener({ ...marked, name: "" })),
      },
    };
    onTestFinished(sayMarks([unnamed], (text) => said.push(text)));
    const asked = fieldsOf(await mac.call("device.owner.ask", {}));
    await at.terminalSays({ code: asked.code }, { yes: true });
    await vi.waitFor(() =>
      expect(said).toEqual([
        "A device was marked as yours on Studio. If that wasn't you, remove it under Paired devices.",
      ]),
    );
  });
});

it("#4280: with a Mac's two engines paired, a device marked as yours is said to be on the one that marked it", () => {
  const machines = createStore<readonly Runtime[]>([]);
  const told: ((marked: { deviceId: string; name: string; app: boolean }) => void)[] = [];
  const engine = (withApp: boolean) => ({
    machines,
    client: { state: { connection: { gatewayId: `mark-${withApp}`, computer: "Studio" } } },
    redact: (text: string) => text,
    engineSession: { computer: "Studio", named: true, withApp },
    ownMark: { onDeviceMarked: (each: (typeof told)[number]) => (told.push(each), () => {}) },
  });
  const both = [false, true].map(engine) as unknown as Runtime[];
  machines.set(both);
  const said: string[] = [];
  onTestFinished(sayMarks(both, (text) => said.push(text)));
  for (const tell of told) tell({ deviceId: "macbook", name: "MacBook", app: false });
  const line = (where: string) =>
    `MacBook was marked as yours on ${where}. If that wasn't you, remove it under Paired devices.`;
  expect(said).toEqual([line("Studio"), line("Studio (while Clawtrate is open)")]);
});

describe("#4146: the iPhone app says it shows a code", () => {
  it("#4146: says markCode in connection.understands, and the engine takes it", async () => {
    const at = await computer();
    const sent: Record<string, unknown>[] = [];
    const heard: Record<string, unknown>[] = [];
    const phone = engineClient(
      (url) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = ((data: string) => {
          sent.push(JSON.parse(data));
          send(data);
        }) as typeof socket.send;
        socket.on("message", (data) => heard.push(JSON.parse(String(data))));
        return socket as unknown as EngineSocket;
      },
      `ws://127.0.0.1:${at.server.port}/ws`,
      { device: at.device },
      new AttachmentStore({ newId: randomUUID }),
    );
    onTestFinished(() => phone.engine.stop());
    await phone.client.connect({ url: `ws://127.0.0.1:${at.server.port}/ws` });
    const said = () => sent.find(({ kind }) => kind === "connection.understands");
    await vi.waitFor(() => expect(said()).toBeDefined());
    expect(said()!.payload).toMatchObject({ markCode: true });
    await vi.waitFor(() =>
      expect(heard.find(({ id }) => id === said()!.id)).toMatchObject({ t: "answer", ok: true }),
    );
  });
});
