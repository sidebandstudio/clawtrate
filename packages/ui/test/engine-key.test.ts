// The engine's own key, which devices check, gone or unreadable: what each screen that needs it
// says, and Make a new key, which asks first and then goes on with what was asked. Mounted, on a
// made-up bridge; every name, link and command is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type OtherComputer,
} from "@clawtrate/core";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { onClick?: () => void; onChange?: (event: unknown) => void };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; toJSON(): unknown; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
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
const { KEY_WORDS, keyWordsOf } = await import("../src/EngineKey.tsx");
const { OtherPhone } = await import("../src/OtherComputer.tsx");
const { OWN_MARK_WORDS } = await import("../src/setup/own-mark-words.ts");
const { AddPage } = await import("../src/setup/WorkMachines.tsx");
const { MachinePhoneRow, refusalOf } = await import("../src/setup/MachinesSection.tsx");
const { ThisMacPhoneSheet, ThisMacSharing } = await import("../src/ThisMacPhone.tsx");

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
/** Mounts `screen`; each command is answered by the next of its answers. */
async function mount(
  screen: React.ReactElement,
  answers: Partial<Record<BridgeCommand["type"], unknown[]>>,
  connection = mine,
) {
  asked = [];
  const state = { ...initialState, connection, botsElsewhere: true as const };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => state,
    subscribe: () => () => {},
    invoke: async ({ type }: BridgeCommand) => {
      asked.push(type);
      return answers[type]!.shift();
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: screen }));
  });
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
/** Presses the last button that reads `label`: in the question while it is open. */
const press = (label: string) =>
  act(async () => {
    const found = shown.root.findAll((node) => node.type === "button" && textOf(node) === label);
    found.at(-1)!.props.onClick!();
  });

const LINK = "clawtrate://pair?host=mac.example.com&code=MADEUPCODEABCDEFGHIJ";
const made = { kind: "made", link: LINK, expiresAtMs: Date.now() + 60_000 };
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

  it("#4551: a key that can't be read has its own words, and one the engine can't move the command that does", async () => {
    const command =
      "sudo mv /Volumes/Bots/engine/lan/key.pem /Volumes/Bots/engine/lan/key-unreadable-1.pem";
    await mount(sheet({ kind: "no-key", why: "unreadable" }), {
      engineKeyRenew: [{ kind: "by-hand", command }, { kind: "failed" }, { kind: "made" }],
      phoneWifiCode: [made],
    });
    expect(text()).toContain(KEY_UNREADABLE);
    await press("Make a new key");
    await press("Make a new key");
    expect(text()).toContain(
      "Clawtrate can't move the old key. Run this in Terminal on this Mac, then press Try again.",
    );
    expect(text()).toContain(command);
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
    const code = {
      kind: "made",
      code: "MADEUPCODEABCDEFGHIJ",
      expiresAt: Date.now() + 60_000,
      host: null,
      engineId: "engine-made-up",
    };
    const page = createElement(AddPage, { home: "this Mac", homeAtStart: "This Mac", onSsh() {} });
    await mount(page, { workCode: [gone, code], engineKeyRenew: [{ kind: "made" }] });
    await press("Make a code");
    expect(text()).toContain(KEY_GONE);
    await press("Make a new key");
    await press("Make a new key");
    expect(asked).toEqual(["workCode", "engineKeyRenew", "workCode"]);
    expect(text()).toContain(code.code);
    await act(() => shown.unmount());

    const there = createElement(AddPage, { home: "studio", homeAtStart: "studio", onSsh() {} });
    await mount(there, { workCode: [gone, code] }, theirs);
    await press("Make a code");
    expect(text()).toContain(KEY_WORDS.there.gone("studio"));
    expect(buttons()).not.toContain("Make a new key");
    await press("Try again");
    expect(asked).toEqual(["workCode", "workCode"]);
    expect(text()).toContain(code.code);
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
      expect(buttons()).toEqual(["Make a code"]);
      expect(refusalOf(`key-${why}`, "studio")).toEqual({
        line: [KEY_WORDS.there[why]("studio")],
        button: "again",
      });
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

  it("#4124: this Mac's background engine names Terminal alone, on each screen that adds a device, with its command in a box that copies it, and another computer keeps its words", async () => {
    const program = "~/.local/bin/clawtrate-engine";
    const command = `${program} pair --new-key`;
    const copied: string[] = [];
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      clipboard: { writeText: async (text: string) => void copied.push(text) },
    });
    const backgroundEngine = { state: "open", launcher: true, app: "on" } as const;
    const background: ConnectionState = { ...theirs, backgroundEngine };
    const other: OtherComputer = {
      name: "studio",
      host: "studio.example.net",
      current: true,
      here: "this Mac",
    };
    const elsewhere: ConnectionState = { ...background, otherComputer: other };
    /** The sentence, then the command in its box, whose button copies all of it; or no box. */
    const copies = async (words: string, run: string | null) => {
      expect(boxes().map((box) => box.command)).toEqual(run === null ? [] : [run]);
      if (run === null) return;
      expect(words).not.toContain("clawtrate-engine");
      expect(text().indexOf(run)).toBeGreaterThan(text().indexOf(words));
      const { button } = boxes()[0]!;
      expect(button.props["aria-label"]).toBe("Copy command");
      copied.length = 0;
      await act(async () => button.props.onClick!());
      expect(copied).toEqual([run]);
    };
    for (const why of ["gone", "unreadable"] as const) {
      const said = {
        gone: "This Mac lost the key your devices check. To add a device, make a new key in Terminal, then make a new code here. Phones and other computers that check the old key must then be connected again.",
        unreadable:
          "Clawtrate can't read the key your devices check on this Mac. Restart this Mac first. If that doesn't help, make a new key in Terminal, then make a new code here. Phones and other computers that check the old key must then be connected again.",
      }[why];
      const noKey = { kind: "no-key", why };
      const phone = (name: string) =>
        createElement(OtherPhone, { other: { name }, ask: 0, onAsked() {} });
      const add = (home: string) => createElement(AddPage, { home, homeAtStart: home, onSsh() {} });
      // With no launcher in its place, the program's name alone, as before.
      const bare = { ...background, backgroundEngine: { state: "open", app: "on" } as const };
      for (const [page, answers, connection, words, run] of [
        [phone("this Mac"), { otherComputerPhoneCode: [noKey] }, background, said, command],
        [add("This Mac"), { workCode: [noKey] }, background, said, command],
        [add("This Mac"), { workCode: [noKey] }, bare, said, "clawtrate-engine pair --new-key"],
        [
          phone("studio"),
          { otherComputerPhoneCode: [noKey] },
          elsewhere,
          KEY_WORDS.there[why]("studio"),
          null,
        ],
        // One a person called so: its name stays as it is, also at the head of the sentence.
        [
          phone("this Mac"),
          { otherComputerPhoneCode: [noKey] },
          elsewhere,
          KEY_WORDS.there[why]("this Mac"),
          null,
        ],
        [add("studio"), { workCode: [noKey] }, elsewhere, KEY_WORDS.there[why]("studio"), null],
      ] as const) {
        await mount(page, answers as unknown as Parameters<typeof mount>[1], connection);
        await press("Make a code");
        expect(text()).toContain(words);
        expect(buttons()).not.toContain("Make a new key");
        await copies(words, run);
        await act(() => shown.unmount());
      }
      const row = (stop: ReturnType<typeof refusalOf>) =>
        createElement(MachinePhoneRow, {
          name: "This Mac",
          stop,
          asking: false,
          busy: false,
          onPress() {},
        });
      await mount(row(refusalOf(`key-${why}`, "This Mac", keyWordsOf(background, []))), {});
      await copies(said, command);
      await act(() => shown.unmount());
      await mount(row(refusalOf(`key-${why}`, "studio")), {});
      await copies(KEY_WORDS.there[why]("studio"), null);
      expect(refusalOf(`key-${why}`, "studio").line).toEqual([KEY_WORDS.there[why]("studio")]);
      expect(KEY_WORDS.there[why]("studio")).toContain(
        `make a new key there, in Clawtrate or with ${program} pair --new-key in Terminal. Then make a new code here.`,
      );
      if (why === "gone") await act(() => shown.unmount());
    }
  });
});
