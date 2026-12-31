// The engine's own key, which devices check, gone or unreadable: what each screen that needs it
// says, and Make a new key, which asks first and then goes on with what was asked. Mounted, on a
// made-up bridge; every name, link and command is made up.
import {
  initialState,
  readWorkInvitation,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type OtherComputer,
  type WorkCode,
} from "@clawtrate/core";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as clipboard from "../src/clipboard.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { onClick?: () => void; onChange?: (event: unknown) => void };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = {
  root: Instance;
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(element: { props: Record<string, unknown> }): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
vi.stubGlobal("document", { activeElement: null });

const { BridgeProvider } = await import("../src/bridge.tsx");
const { KEY_WORDS } = await import("../src/EngineKey.tsx");
const { OtherPhone } = await import("../src/OtherComputer.tsx");
const { MACHINES_WORDS } = await import("../src/setup/machine-words.ts");
const { OWN_MARK_WORDS } = await import("../src/setup/own-mark-words.ts");
const { AddPage } = await import("../src/setup/WorkMachines.tsx");
const { MachinePage, machinesOf, refusalOf } = await import("../src/setup/MachinesSection.tsx");
const phoneScreens = await import("../src/ThisMacPhone.tsx");
const { ThisMacPhoneCards, ThisMacPhoneSheet, ThisMacSharing } = phoneScreens;

/** This Mac's own engine, its owner the desktop app. */
const mine: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
  scopes: ["read", "operate", "manage", "owner"],
  lan: { on: true, listening: false, reason: "no-certificate" },
};
/** The bots of another computer, joined with a setup code. */
const theirs: ConnectionState = { ...mine, scopes: ["read", "operate", "manage"] };

let shown: Renderer;
let asked: string[];
/** The same commands, whole. */
let sent: BridgeCommand[];
/** The titles given the keyboard, each by its class. */
let focused: unknown[];
/** Another `screen` in the place of the one mounted, on the same bridge. */
let change: (screen: React.ReactElement) => Promise<void>;
/** Mounts `screen`; each command is answered by the next of its answers. */
async function mount(
  screen: React.ReactElement,
  answers: Partial<Record<BridgeCommand["type"], unknown[]>>,
  connection = mine,
) {
  asked = [];
  sent = [];
  focused = [];
  const state = { ...initialState, connection, botsElsewhere: true as const };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      asked.push(command.type);
      sent.push(command);
      return answers[command.type]!.shift();
    },
  } as unknown as ClawtrateBridge;
  const on = (children: React.ReactElement) => createElement(BridgeProvider, { bridge, children });
  await act(async () => {
    shown = create(on(screen), {
      createNodeMock: ({ props }) =>
        props.tabIndex === -1 ? { focus: () => focused.push(props.className) } : null,
    });
  });
  change = (next) => act(async () => shown.update(on(next)));
}
afterEach(() => act(() => shown.unmount()));

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown.root);
const buttons = () => shown.root.findAll((node) => node.type === "button").map(textOf);
/** The commands shown in a box of their own, each with its copy button. */
const boxes = () =>
  shown.root
    .findAll((node) => node.type === "div" && node.props.className === "other-code")
    .map((box) => ({
      command: textOf(box.findAll((node) => node.type === "code")[0]!),
      button: box.findAll((node) => node.type === "button")[0]!,
    }));
/** What stands behind Other ways, closed until it is pressed. */
const ways = () => shown.root.findAll((node) => node.type === "details").map(textOf);
/** Presses the last button that reads `label`: in the question while it is open. */
const press = (label: string) =>
  act(async () => {
    const found = shown.root.findAll((node) => node.type === "button" && textOf(node) === label);
    found.at(-1)!.props.onClick!();
  });

const LINK = "clawtrate://pair?host=mac.example.com&code=MADEUPCODEABCDEFGHIJ";
const made = { kind: "made", link: LINK, expiresAtMs: Date.now() + 60_000 };
const workCode = (): Extract<WorkCode, { kind: "made" }> => ({
  kind: "made",
  code: "MADEUPCODEABCDEFGHIJ",
  expiresAt: Date.now() + 60_000,
  host: "office.example.net",
  engineId: "12345678-1234-4567-8901-123456789abc",
  key: "A".repeat(43),
});

async function expectWorkCode(answer: ReturnType<typeof workCode>) {
  expect(text()).not.toContain(answer.code);
  const copy = vi.spyOn(clipboard, "copyText").mockResolvedValue("copied");
  try {
    await press("Copy code");
    expect(copy).toHaveBeenCalledTimes(1);
    expect(readWorkInvitation(copy.mock.calls[0]?.[0])).toEqual({
      host: answer.host,
      engineId: answer.engineId,
      code: answer.code,
      via: "key",
      fingerprint: answer.key,
    });
  } finally {
    copy.mockRestore();
  }
}

const gone = { kind: "no-key", why: "gone" } as const;
const sheet = (answer: typeof gone | { kind: "no-key"; why: "unreadable" } = gone) =>
  createElement(ThisMacPhoneSheet, {
    connection: mine,
    initial: { kind: "problem", answer },
    onClose() {},
  });

describe("#4551: the engine's own key, on the screens that add a device", () => {
  it("#4551: the phone's sheet says the key is gone, asks before it makes a new one, then makes the code", async () => {
    await mount(sheet(), { engineKeyRenew: [{ kind: "made" }], phoneWifiCode: [made] });
    expect(text()).toContain(KEY_GONE);
    expect(buttons()).not.toContain("Try again");
    await press("Make a new key");
    expect(text()).toContain("Make a new key?");
    expect(text()).toContain(
      "Devices that check the old key stop connecting. Each needs a new setup code.",
    );
    expect(asked).toEqual([]);
    await press("Make a new key");
    expect(asked).toEqual(["engineKeyRenew", "phoneWifiCode"]);
    expect(text()).not.toContain("Make a new key?");
    expect(text()).toContain("Scan this with Clawtrate on your iPhone");
  });

  it("#4551: Cancel makes no key and leaves the sheet as it was", async () => {
    await mount(sheet(), {});
    await press("Make a new key");
    await press("Cancel");
    expect(asked).toEqual([]);
    expect(text()).not.toContain("Make a new key?");
    expect(text()).toContain(KEY_GONE);
  });

  it("#4551: Cancel while a new key is being made goes on with nothing once there is one", async () => {
    let answer = (_answer: unknown) => {};
    const later = new Promise((resolve) => (answer = resolve));
    await mount(sheet(), { engineKeyRenew: [later], phoneWifiCode: [made] });
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain("Making a new key…");
    await press("Cancel");
    await act(async () => answer({ kind: "made" }));
    expect(asked).toEqual(["engineKeyRenew"]);
    expect(text()).toContain(KEY_GONE);
  });

  it("#4551: a key that can't be read has its own words, and one the engine can't move the command that does behind Other ways", async () => {
    const command =
      "sudo mv /Volumes/Bots/engine/lan/key.pem /Volumes/Bots/engine/lan/key-unreadable-1.pem";
    await mount(sheet({ kind: "no-key", why: "unreadable" }), {
      engineKeyRenew: [{ kind: "by-hand", command }, { kind: "failed" }, { kind: "made" }],
      phoneWifiCode: [made],
    });
    expect(text()).toContain(KEY_UNREADABLE);
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain("Clawtrate can't move the old key. Its file or folder may be locked.");
    expect(ways()).toEqual([expect.stringContaining(command)]);
    expect(ways()[0]).toContain("Run this in Terminal on this Mac, then press Try again.");
    expect(boxes()).toEqual([]);
    await press("Try again");
    expect(text()).toContain("Couldn't make a new key. Press Try again.");
    expect(text()).not.toContain(command);
    await press("Try again");
    expect(asked).toEqual(["engineKeyRenew", "engineKeyRenew", "engineKeyRenew", "phoneWifiCode"]);
  });

  it("#4551: a typed address goes on to its own code once there is a new key", async () => {
    await mount(
      createElement(ThisMacPhoneSheet, {
        connection: mine,
        initial: { kind: "offer" },
        onClose() {},
      }),
      { phoneAddressCode: [gone, made], engineKeyRenew: [{ kind: "made" }] },
    );
    await press("Have a secure address?");
    await act(async () =>
      shown.root.findAll((node) => node.type === "input")[0]!.props.onChange!({
        target: { value: "https://mac.example.com" },
      }),
    );
    await press("Make a code");
    expect(text()).toContain(KEY_GONE);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked).toEqual(["phoneAddressCode", "engineKeyRenew", "phoneAddressCode"]);
    expect(text()).toContain("mac.example.com, the address you gave.");
  });

  it.each(["failed", "rejected"])(
    "#8532: a new code for an address that isn't made (%s) leaves the old code's sheet, with the address and why under its field",
    async (how) => {
      const answer = how === "failed" ? { kind: "failed" } : Promise.reject(new Error("Gone"));
      if (answer instanceof Promise) answer.catch(() => {});
      await mount(
        createElement(ThisMacPhoneSheet, {
          connection: mine,
          initial: { kind: "offer" },
          onClose() {},
        }),
        { phoneAddressCode: [{ ...made, expiresAtMs: Date.now() - 60_000 }, answer] },
      );
      const field = () => shown.root.findAll((node) => node.type === "input")[0]!;
      await press("Have a secure address?");
      await act(async () =>
        field().props.onChange!({ target: { value: "https://mac.example.com" } }),
      );
      await press("Make a code");
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(text()).toContain("This code has expired.");
      });
      await press("Make a new code");
      expect(text()).not.toContain("Making a code…");
      expect(text()).toContain("Couldn't make a code. Press Try again.");
      expect(field().props.value).toBe("https://mac.example.com");
    },
  );

  it("#4551: the Sharing card has Make a new key in place of Try again, and turns nothing on itself", async () => {
    await mount(createElement(ThisMacSharing, { connection: mine }), {
      engineKeyRenew: [{ kind: "made" }],
    });
    expect(text()).toContain(KEY_GONE);
    expect(buttons()).toEqual(["Make a new key", "Turn off sharing…"]);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked).toEqual(["engineKeyRenew"]);
    expect(text()).not.toContain("Make a new key?");
  });

  it("#4551: Add a computer makes the key and then its code, but only on this Mac's own engine", async () => {
    const code = workCode();
    const page = createElement(AddPage, { home: "this Mac", homeAtStart: "This Mac", onSsh() {} });
    await mount(page, { workCode: [gone, code], engineKeyRenew: [{ kind: "made" }] });
    await press("Make a code");
    expect(text()).toContain(KEY_GONE);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked).toEqual(["workCode", "engineKeyRenew", "workCode"]);
    await expectWorkCode(code);
    await act(() => shown.unmount());

    const there = createElement(AddPage, { home: "studio", homeAtStart: "studio", onSsh() {} });
    await mount(there, { workCode: [gone, code] }, theirs);
    await press("Make a code");
    expect(text()).toContain(KEY_WORDS.there.gone("studio"));
    expect(buttons()).not.toContain("Make a new key");
    await press("Try again");
    expect(asked).toEqual(["workCode", "workCode"]);
    await expectWorkCode(code);
  });

  it.each([
    ["gone", "This Mac lost the key"],
    ["unreadable", "on this Mac. Restart this Mac first."],
  ] as const)(
    "#2531: Add a computer with its key %s says this Mac small, and raised only at a sentence's head",
    async (why, said) => {
      const page = createElement(AddPage, {
        home: "this Mac",
        homeAtStart: "This Mac",
        onSsh() {},
      });
      await mount(page, { workCode: [{ kind: "no-key", why }] }, theirs);
      await press("Make a code");
      expect(text()).toContain(said);
    },
  );

  it("#4551: another computer's phone code names that computer, with no button to make its key", async () => {
    const other: OtherComputer = {
      name: "studio",
      host: "studio.example.net",
      current: true,
      here: "this Mac",
    };
    for (const why of ["gone", "unreadable"] as const) {
      await mount(
        createElement(OtherPhone, { other, ask: 0, onAsked() {} }),
        { otherComputerPhoneCode: [{ kind: "no-key", why }] },
        theirs,
      );
      await press("Make a code");
      expect(text()).toContain(KEY_WORDS.there[why]("studio"));
      expect(buttons()).toContain("Make a code");
      expect(buttons()).not.toContain("Make a new key");
      expect(KEY_WORDS.there[why]("studio")).not.toContain("clawtrate-engine");
      expect(ways()).toEqual([
        expect.stringContaining("~/.local/bin/clawtrate-engine pair --new-key"),
      ]);
      if (why === "gone") await act(() => shown.unmount());
    }
  });

  it("#3617: another computer's phone code says where to mark the phone, or why no code is made there", async () => {
    const phone = createElement(OtherPhone, { other: { name: "studio" }, ask: 0, onAsked() {} });
    const waits = { ...made, waitsForMark: true };
    const named = { ...theirs, gatewayName: "studio" };
    await mount(phone, { otherComputerPhoneCode: [waits] }, named);
    await press("Make a code");
    expect(text()).toContain(
      "Once it has joined, open Settings › Computers › studio on the iPhone and tap Mark as yours.",
    );
    await act(() => shown.unmount());
    for (const [why, line] of [
      ["unconfirmable", OWN_MARK_WORDS.unconfirmable("studio")],
      ["not-administrator", OWN_MARK_WORDS.notAdministrator("studio")],
    ] as const) {
      await mount(phone, { otherComputerPhoneCode: [{ kind: "no-mark", why }, made] }, named);
      await press("Make a code");
      expect(text()).toContain(line);
      expect(boxes()).toEqual([]);
      expect(refusalOf(`mark-${why}`, "studio")).toEqual({ line: [line], button: "again" });
      // Asked again once that is put right.
      await press("Make a code");
      expect(text()).not.toContain(line);
      expect(text()).not.toContain("Mark as yours");
      if (why === "unconfirmable") await act(() => shown.unmount());
    }
  });

  it("#4124: this Mac's background engine has its key made again on each screen that adds a device, and another computer keeps its words", async () => {
    const backgroundEngine = { state: "open", app: "on" } as const;
    const background: ConnectionState = { ...theirs, backgroundEngine };
    const other: OtherComputer = {
      name: "studio",
      host: "studio.example.net",
      current: true,
      here: "this Mac",
    };
    const elsewhere: ConnectionState = { ...background, otherComputer: other };
    const phone = (name: string) =>
      createElement(OtherPhone, { other: { name }, ask: 0, onAsked() {} });
    const add = (home: string) => createElement(AddPage, { home, homeAtStart: home, onSsh() {} });
    const work = workCode();
    for (const [why, words] of [
      ["gone", KEY_GONE],
      ["unreadable", KEY_UNREADABLE],
    ] as const) {
      const noKey = { kind: "no-key", why };
      for (const [page, asks, code] of [
        [phone("this Mac"), "otherComputerPhoneCode", made],
        [add("This Mac"), "workCode", work],
      ] as const) {
        const answers = { [asks]: [noKey, code], backgroundEngineNewKey: [{ kind: "done" }] };
        await mount(page, answers, background);
        await press("Make a code");
        expect(text()).toContain(words);
        expect(boxes()).toEqual([]);
        // It asks first; the code is then made without another press.
        await press("Make a new key");
        expect(text()).toContain("Make a new key?");
        expect(asked).toEqual([asks]);
        await press("Make a new key");
        expect(asked).toEqual([asks, "backgroundEngineNewKey", asks]);
        if (asks === "workCode") await expectWorkCode(work);
        expect(text()).not.toContain(words);
        expect(text()).not.toContain("Terminal");
        await act(() => shown.unmount());
      }
      for (const [page, asks, name] of [
        [phone("studio"), "otherComputerPhoneCode", "studio"],
        // One a person called so: its name stays as it is, also at the head of the sentence.
        [phone("this Mac"), "otherComputerPhoneCode", "this Mac"],
        [add("studio"), "workCode", "studio"],
      ] as const) {
        await mount(page, { [asks]: [noKey] }, elsewhere);
        await press("Make a code");
        expect(text()).toContain(KEY_WORDS.there[why](name));
        expect(buttons()).not.toContain("Make a new key");
        expect(boxes()).toEqual([]);
        await act(() => shown.unmount());
      }
      expect(KEY_WORDS.there[why]("studio")).toContain(
        "make a new key there, in Settings › Computers. Then make a new code here.",
      );
    }
    await mount(phone("studio"), {}, elsewhere);
  });
});

describe("#7445: a computer reached over SSH has its key made again from here", () => {
  const TITLE = "Make a new key on homelab?";
  const LINE =
    "Every other device that knows the old key has to be connected again. Clawtrate connects this one by itself.";
  const kept = {
    ...{ id: "homelab-1", target: "homelab", name: "homelab" },
    ...{ current: true, revoked: false, removal: null },
  };
  /** The bots of a computer over SSH, connected. */
  const box: ConnectionState = {
    ...theirs,
    computer: "homelab",
    otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
    machine: { kept, list: [kept], run: null },
  };
  /** Its engine has no key to show, so the app isn't connected. */
  const lost: ConnectionState = {
    ...box,
    status: "disconnected",
    wait: { since: 1, failed: 1, gaveUp: { why: "key", found: "none" } },
  };
  const page = (connection: ConnectionState) =>
    createElement(MachinePage, {
      machine: machinesOf(connection, [])[0]!,
      connection,
      ...{ here: "this Mac", hereState: null, onDetails: null, phoneAsk: 0 },
      other: connection.otherComputer ?? null,
      pages: { open() {} },
      ...{ onRemove() {}, onConnectAgain() {}, onInstall() {}, onTurnedAway() {} },
      ...{ onGone() {}, onClose() {}, onPhoneAsked() {} },
    });
  const renewals = () => sent.filter(({ type }) => type === "machineConnectAgain");

  it("#7445: with no key to show, its page has Make a new key beside Connect again and no command, and asks before it makes one", async () => {
    await mount(page(lost), { machineConnectAgain: [{ state: "done" }] }, lost);
    expect(text()).toContain("homelab has no key to show");
    expect(buttons()).toEqual(expect.arrayContaining(["Make a new key", "Connect again"]));
    expect(text()).not.toContain("clawtrate-engine");
    await press("Make a new key");
    expect(text()).toContain(TITLE);
    expect(text()).toContain(LINE);
    expect(renewals()).toEqual([]);
    await press("Cancel");
    expect(text()).not.toContain(TITLE);
    expect(renewals()).toEqual([]);
    await press("Make a new key");
    await press("Make a new key");
    expect(renewals()).toEqual([
      expect.objectContaining({ type: "machineConnectAgain", newKey: true, homeId: "homelab-1" }),
    ]);
    expect(text()).not.toContain(TITLE);
  });

  it("#7445: a replacement on the same computer needs a separate Connect again", async () => {
    await mount(page(lost), { machineConnectAgain: [{ state: "other-installation" }] }, lost);
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain("Did you reinstall Clawtrate on homelab?");
    expect(buttons()).not.toContain("Try again");
    expect(text()).toContain("Connect again");
    expect(renewals()).toHaveLength(1);
    expect(ways()).toEqual([]);
  });

  it("#7445: when the key check also gets no answer, the question leaves the result open", async () => {
    await mount(page(lost), { machineConnectAgain: [{ state: "key-unconfirmed" }] }, lost);
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain("Couldn't check the key on homelab.");
    expect(text()).not.toContain("Couldn't make a new key");
    expect(ways()).toEqual([]);
  });

  it("#7445: what stopped it is said where it was asked, with Try again and the command behind Other ways", async () => {
    const answers = [{ state: "busy" }, { state: "no-new-key" }, { state: "ssh-failed" }];
    await mount(page(lost), { machineConnectAgain: answers }, lost);
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain(MACHINES_WORDS.busy);
    expect(ways()).toEqual([]);
    await press("Try again");
    expect(text()).toContain("Couldn't make a new key on homelab. Press Try again.");
    expect(ways()).toEqual([
      expect.stringContaining("~/.local/bin/clawtrate-engine pair --new-key"),
    ]);
    // A connection that then fails is the page's to say.
    await press("Try again");
    expect(text()).not.toContain(TITLE);
    expect(renewals()).toHaveLength(3);
  });

  it("#7445: a device's code goes on by itself once a lost key was made again there", async () => {
    await mount(
      page(box),
      { otherComputerPhoneCode: [gone, made], machineConnectAgain: [{ state: "done" }] },
      box,
    );
    await press("Make a code");
    expect(text()).toContain(KEY_WORDS.overSsh.gone("homelab"));
    expect(text()).not.toContain("clawtrate-engine");
    await press("Make a new key");
    expect(text()).toContain(TITLE);
    await press("Make a new key");
    const flow = ["otherComputerPhoneCode", "machineConnectAgain"];
    expect(asked.filter((type) => flow.includes(type))).toEqual([...flow, flow[0]]);
    expect(text()).not.toContain(TITLE);
    expect(text()).toContain("Scan this with Clawtrate on your iPhone");
  });

  it("#7445: a key that can't be read there keeps Try again as the main button, with Make a new key under it", async () => {
    const unreadable = { kind: "no-key", why: "unreadable" };
    await mount(page(box), { otherComputerPhoneCode: [unreadable, made] }, box);
    await press("Make a code");
    expect(text()).toContain(KEY_WORDS.overSsh.unreadable("homelab"));
    const main = shown.root.findAll(
      (node) => node.type === "button" && node.props["data-variant"] === "primary",
    );
    expect(main.map(textOf)).toEqual(["Try again"]);
    expect(buttons()).toContain("Make a new key");
    // The paired devices list has its own Try again below this one.
    await act(async () => {
      main[0]!.props.onClick!();
    });
    expect(renewals()).toEqual([]);
    expect(text()).toContain("Scan this with Clawtrate on your iPhone");
  });

  it("#7445: a computer added with a setup code has no Make a new key, and its command only behind Other ways", async () => {
    const { machine: _machine, ...joined } = lost;
    await mount(page(joined), {}, joined);
    expect(text()).toContain("homelab has no key to show");
    expect(buttons()).toContain("Paste a setup code");
    expect(buttons()).not.toContain("Make a new key");
    expect(boxes()).toEqual([]);
    expect(ways()).toEqual([
      expect.stringContaining("~/.local/bin/clawtrate-engine pair --new-key"),
    ]);
  });
});

describe("#5752: a key that can't be read is asked for once more before a new one is made", () => {
  const unreadable = { kind: "no-key", why: "unreadable" } as const;
  const AGAIN = `Tried again, with the same result. ${KEY_UNREADABLE}`;
  /** The screen's own buttons, without the "i"s, the fold and Close; the filled one with a star. */
  const choices = () =>
    shown.root
      .findAll(
        (node) =>
          node.type === "button" &&
          String(node.props.className).split(" ").includes("button") &&
          textOf(node) !== "",
      )
      .map((node) => `${node.props["data-variant"] === "primary" ? "*" : ""}${textOf(node)}`);
  const alerts = () => shown.root.findAll((node) => node.props.role === "alert").map(textOf);
  const later = () => {
    let answer = (_answer: unknown) => {};
    const promise = new Promise((resolve) => (answer = resolve));
    return { promise, answer: (value: unknown) => act(async () => answer(value)) };
  };
  const tunnel = { available: true, on: true, ours: true };

  it("#5752: Try again is the phone sheet's main button, and a key it finds readable goes on to the code", async () => {
    const first = later();
    await mount(sheet(unreadable), { phoneWifiCode: [first.promise] });
    expect(alerts()).toEqual([KEY_UNREADABLE]);
    expect(choices()).toEqual(["*Try again", "Make a new key"]);
    await press("Try again");
    // It says that it asks, and another press meanwhile asks for nothing more.
    expect(choices()).toEqual(["*Turning on…"]);
    await press("Turning on…");
    await first.answer(made);
    expect(asked).toEqual(["phoneWifiCode"]);
    expect(text()).toContain("Scan this with Clawtrate on your iPhone");
  });

  it("#5752: Try again that finds it unreadable still says that it tried, with the same choices", async () => {
    await mount(sheet(unreadable), { phoneWifiCode: [unreadable, unreadable, gone] });
    for (const _ of [1, 2]) {
      await press("Try again");
      expect(alerts()).toEqual([AGAIN]);
      expect(choices()).toEqual(["*Try again", "Make a new key"]);
    }
    // Gone by now: only a new key helps.
    await press("Try again");
    expect(alerts()).toEqual([KEY_GONE]);
    expect(choices()).toEqual(["*Make a new key"]);
    expect(asked).toEqual(["phoneWifiCode", "phoneWifiCode", "phoneWifiCode"]);
  });

  it("#5752: a key that is gone keeps Make a new key as the main button, with no Try again", async () => {
    await mount(sheet(gone), {});
    expect(alerts()).toEqual([KEY_GONE]);
    expect(choices()).toEqual(["*Make a new key"]);
  });

  it("#5752: Make a new key beside Try again still asks its question first, then makes the code", async () => {
    await mount(sheet(unreadable), { engineKeyRenew: [{ kind: "made" }], phoneWifiCode: [made] });
    await press("Make a new key");
    expect(text()).toContain("Make a new key?");
    expect(asked).toEqual([]);
    await press("Cancel");
    expect(asked).toEqual([]);
    expect(choices()).toEqual(["*Try again", "Make a new key"]);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked).toEqual(["engineKeyRenew", "phoneWifiCode"]);
    expect(text()).toContain("Scan this with Clawtrate on your iPhone");
  });

  it("#5752: a sheet closed while Try again asks goes on with nothing", async () => {
    const first = later();
    let closed = 0;
    const open = createElement(ThisMacPhoneSheet, {
      connection: mine,
      initial: { kind: "problem", answer: unreadable },
      onClose: () => void (closed += 1),
    });
    await mount(open, { phoneWifiCode: [first.promise] });
    await press("Try again");
    await act(() => shown.unmount());
    await first.answer(unreadable);
    expect(asked).toEqual(["phoneWifiCode"]);
    expect(closed).toBe(0);
  });

  it("#5752: With Tailscale and a typed address have Try again too, each for its own code", async () => {
    const both = { ...mine, tunnel };
    const open = createElement(ThisMacPhoneSheet, {
      connection: both,
      initial: { kind: "offer" },
      onClose() {},
    });
    await mount(
      open,
      {
        phoneTailscaleLook: [{ kind: "looked" }],
        phoneTailscaleCode: [unreadable, unreadable],
        phoneAddressCode: [unreadable, unreadable, made],
      },
      both,
    );
    await press("Make a code");
    expect(alerts()).toEqual([KEY_UNREADABLE]);
    expect(choices()).toEqual(["*Turn on", "Try again", "Make a new key"]);
    await press("Try again");
    expect(alerts()).toEqual([AGAIN]);

    await press("Have a secure address?");
    await act(async () =>
      shown.root.findAll((node) => node.type === "input")[0]!.props.onChange!({
        target: { value: "https://mac.example.com" },
      }),
    );
    await press("Make a code");
    expect(alerts()).toEqual([AGAIN, KEY_UNREADABLE]);
    expect(choices().slice(3)).toEqual(["Try again", "Make a new key"]);
    await press("Try again");
    expect(alerts()).toEqual([AGAIN, AGAIN]);
    await press("Try again");
    expect(asked.filter((type) => type === "phoneTailscaleCode")).toHaveLength(2);
    expect(asked.filter((type) => type === "phoneAddressCode")).toHaveLength(3);
    expect(asked).not.toContain("engineKeyRenew");
    expect(text()).toContain("mac.example.com, the address you gave.");
  });

  it("#5752: the Sharing card tries the key again, and says what that try was answered", async () => {
    const lan = { on: true, listening: false, reason: "key-unreadable" } as const;
    const card = { ...mine, lan };
    const [first, second] = [later(), later()];
    await mount(
      createElement(ThisMacSharing, { connection: card }),
      {
        phoneWifiOn: [first.promise, second.promise, { kind: "port-taken", port: 4791 }, gone],
        engineKeyRenew: [{ kind: "made" }],
      },
      card,
    );
    expect(text()).toContain(KEY_UNREADABLE);
    expect(choices()).toEqual(["Try again", "Make a new key", "Turn off sharing…"]);
    // Only what a try was answered is an alert. The sentence stays in place while one asks.
    expect(alerts()).toEqual([]);
    await press("Try again");
    expect(choices()).toEqual(["Turning on…", "Make a new key", "Turn off sharing…"]);
    expect(text()).toContain(KEY_UNREADABLE);
    expect(alerts()).toEqual([]);
    await press("Turning on…");
    await press("Make a new key");
    expect(text()).not.toContain("Make a new key?");
    await first.answer(unreadable);
    expect(asked).toEqual(["phoneWifiOn"]);
    expect(alerts()).toEqual([AGAIN]);
    await press("Try again");
    expect(alerts()).toEqual([AGAIN]);
    await second.answer(unreadable);
    expect(alerts()).toEqual([AGAIN]);
    // The key can be read now, and something else is in the way: no words of the key any more.
    await press("Try again");
    expect(alerts()).toEqual([
      expect.stringContaining("Another program on this Mac is in the way (port 4791)."),
    ]);
    expect(choices()).toEqual(["Try again", "Turn off sharing…"]);
    await press("Try again");
    expect(text()).toContain(KEY_GONE);
    expect(choices()).toEqual(["Make a new key", "Turn off sharing…"]);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked.slice(4)).toEqual(["engineKeyRenew"]);
  });

  /** The card and Make a code on this Mac's page, whose engine's own reason `says` changes. */
  const page = async (answers: Parameters<typeof mount>[1], lan: ConnectionState["lan"]) => {
    const screen = (now: ConnectionState["lan"]) => {
      const connection = { ...mine, lan: now! };
      return createElement(
        "div",
        null,
        createElement(ThisMacPhoneCards, { key: 1, connection, owner: "a", ask: 0, onAsked() {} }),
        createElement(ThisMacSharing, { key: 2, connection }),
      );
    };
    await mount(screen(lan), answers, { ...mine, lan: lan! });
    return { says: (now: ConnectionState["lan"]) => change(screen(now)) };
  };
  const UNREAD = { on: true, listening: false, reason: "key-unreadable", port: 4791 } as const;
  const TAKEN = { ...UNREAD, reason: "port-taken" } as const;
  const IN_THE_WAY = "Another program on this Mac is in the way (port 4791).";

  const ON = { on: true, listening: true, port: 4791 } as const;
  /** The one alert there is, to tell a new one with the same words from the one before. */
  const alert = () => {
    const found = shown.root.findAll((node) => node.props.role === "alert");
    expect(found).toHaveLength(1);
    return found[0];
  };

  it("#5995: the Sharing card's sentence stays while a try asks, and each failed try says it anew", async () => {
    const [second, third] = [later(), later()];
    const answers = { phoneWifiOn: [unreadable, second.promise, third.promise] };
    const { says } = await page(answers, UNREAD);
    await press("Try again");
    const first = alert();
    await press("Try again");
    expect(alert()).toBe(first);
    await second.answer(unreadable);
    expect(alerts()).toEqual([AGAIN]);
    expect(alert()).not.toBe(first);
    // One that works says nothing: the engine's own word that it listens comes next.
    const last = alert();
    await press("Try again");
    await third.answer({ kind: "on" });
    expect(alert()).toBe(last);
    await says(ON);
    expect(alerts()).toEqual([]);
    expect(text()).toContain("Reachable on your Wi-Fi");
  });

  it("#5995: what a try was answered is forgotten once the engine's reason is another, also when the first one comes back", async () => {
    const { says } = await page({ phoneWifiOn: [{ kind: "port-taken", port: 4791 }] }, UNREAD);
    await press("Try again");
    // The answer comes a moment before the engine's reason, which changes nothing on the card.
    const said = alert();
    expect(alerts()).toEqual([expect.stringContaining(IN_THE_WAY)]);
    await says(TAKEN);
    expect(alert()).toBe(said);
    await says(ON);
    await says(UNREAD);
    expect(text()).toContain(KEY_UNREADABLE);
    expect(text()).not.toContain(IN_THE_WAY);
    expect(choices()).toContain("Make a new key");
  });

  it("#5995: once Make a new key goes with its reason, the Sharing card's first line has the keyboard", async () => {
    const { says } = await page({ engineKeyRenew: [{ kind: "made" }] }, UNREAD);
    await press("Make a new key");
    await press("Make a new key");
    expect(focused).toEqual([]);
    await says(TAKEN);
    expect(choices()).toEqual(["*Make a code", "Try again", "Turn off sharing…"]);
    expect(focused).toEqual([expect.stringContaining("settings-card-title")]);
  });

  it("#5995: Make a code's sheet follows the engine's reason while it is open", async () => {
    const { says } = await page({}, UNREAD);
    await press("Make a code");
    expect(alerts()).toEqual([KEY_UNREADABLE]);
    expect(choices()).toContain("*Try again");
    await says(TAKEN);
    expect(alerts()).toEqual([expect.stringContaining(IN_THE_WAY)]);
    expect(text()).not.toContain("Make a new key");
    await says(ON);
    expect(alerts()).toEqual([]);
    expect(choices().filter((label) => label === "*Make a code")).toHaveLength(2);
  });

  it("#5752: a device's and a computer's code on this Mac's bots have Try again, and Make a new key under it", async () => {
    const background: ConnectionState = {
      ...theirs,
      backgroundEngine: { state: "open", app: "on" },
    };
    const phone = createElement(OtherPhone, { other: { name: "this Mac" }, ask: 0, onAsked() {} });
    const add = createElement(AddPage, { home: "this Mac", homeAtStart: "This Mac", onSsh() {} });
    const code = workCode();
    for (const [page, asks, answer, asking] of [
      // The device's button keeps its words while it asks (#5146).
      [phone, "otherComputerPhoneCode", made, "Try again"],
      [add, "workCode", code, "Making a code…"],
    ] as const) {
      const second = later();
      await mount(page, { [asks]: [unreadable, second.promise, answer] }, background);
      await press("Make a code");
      expect(alerts()).toEqual([KEY_UNREADABLE]);
      expect(choices()).toEqual(["*Try again", "Make a new key"]);
      await press("Try again");
      expect(choices()).toEqual([`*${asking}`]);
      expect(alerts()).toEqual([]);
      await press(asking);
      await second.answer(unreadable);
      expect(asked).toEqual([asks, asks]);
      expect(alerts()).toEqual([AGAIN]);
      await press("Make a new key");
      expect(text()).toContain("Make a new key?");
      await press("Cancel");
      await press("Try again");
      expect(asked).toEqual([asks, asks, asks]);
      if (page === phone) {
        expect(text()).toContain("MADEUPCODEABCDEFGHIJ");
        await act(() => shown.unmount());
      } else await expectWorkCode(code);
    }
  });
});
