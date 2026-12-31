// Settings › People (#3617): who is listed and what each may be given, Invite someone with the
// questions before it, a code until someone joins with it, another role and Remove. Mounted, on a
// made-up bridge that answers as the engine does; every name, link and routine is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type PeopleRead,
  type Person,
} from "@clawtrate/core";
import { PEOPLE } from "@clawtrate/engine/people";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & {
    onClick?: (event: unknown) => void;
    onChange?: (event: unknown) => void;
    onSubmit?: (event: unknown) => void;
  };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: React.ReactNode) => children,
}));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
// The menu's two entries, as buttons: where it stands is a browser's to say.
vi.mock("../src/Menu.tsx", async () => {
  const react = await import("react");
  type Entry = { label: string; onSelect(): void };
  return {
    Menu: ({ entries }: { entries: Entry[] }) =>
      react.createElement(
        "menu",
        null,
        entries.map(({ label, onSelect }) =>
          react.createElement("button", { key: label, onClick: onSelect }, label),
        ),
      ),
  };
});
vi.stubGlobal("document", { activeElement: null, body: null });
vi.stubGlobal("requestAnimationFrame", (then: () => void) => void then());
vi.stubGlobal("innerWidth", 1440);

const { BridgeProvider } = await import("../src/bridge.tsx");
const { PeoplePage } = await import("../src/settings/PeoplePage.tsx");

const OWNER: Person = { owner: true, name: "Robin", role: "owner", you: true, devices: [] };
const SAM: Person = {
  id: "sam",
  name: "Sam",
  role: "member",
  devices: [{ id: "d1", name: "Sam's iPhone" }],
};
const KIT: Person = { id: "kit", name: "Kit", role: "manager", devices: [] };
const NOOR: Person = {
  id: "noor",
  name: "Noor",
  role: "owner",
  devices: [
    { id: "d2", name: "Studio" },
    { id: "d3", name: "iPad" },
  ],
};
const ALL = { invites: ["owner", "manager", "member"], change: true } as const;
type Listed = Extract<PeopleRead, { kind: "listed" }>;
const listed = (people: Person[], more: Partial<Listed> = {}): Listed => ({
  kind: "listed",
  // An Owner asks: they may add a device for everyone here, but for the original owner.
  people: people.map((person) =>
    person.owner === true && person.you !== true ? person : { ...person, addsDevice: true },
  ),
  invites: [],
  may: { ...ALL, invites: [...ALL.invites] },
  ...more,
});

let shown: Renderer | undefined;
let asked: BridgeCommand[];
let answers: Partial<Record<BridgeCommand["type"], unknown>>;
let state: ClawtrateState;
const listeners = new Set<() => void>();
const said: string[] = [];
let focused = 0;
let engines = 0;

/** A new state, and the page told of it. */
const set = (more: Partial<ClawtrateState>) =>
  act(async () => {
    state = { ...state, ...more };
    for (const listener of listeners) listener();
  });
/** The engine says the list reads otherwise now. */
const reads = (read: PeopleRead) => {
  answers.listPeople = read;
  return set({ people: (state.people ?? 0) + 1 });
};
async function open(
  read: PeopleRead,
  more: typeof answers = {},
  status: ClawtrateState["connection"]["status"] = "connected",
  info: Partial<HostInfo> = {},
) {
  asked = [];
  answers = { listPeople: read, listUnclaimedRoutines: { kind: "listed", routines: [] }, ...more };
  answers.listDeletedBots ??= { bots: [] };
  const connection: ClawtrateState["connection"] = {
    ...initialState.connection,
    status,
    // Each test's own engine: a window keeps the codes it made by engine.
    gatewayId: `gw-${++engines}`,
    engine: true,
    canOperate: true,
    canManage: true,
    computer: "this Mac",
    scopes: ["read", "operate", "manage", "owner"],
  };
  state = { ...initialState, connection, people: 1 };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", ...info } as HostInfo,
    getState: () => state,
    subscribe: (listener: () => void) => (
      listeners.add(listener),
      () => listeners.delete(listener)
    ),
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      return answers[command.type];
    },
  } as unknown as ClawtrateBridge;
  const page = createElement(PeoplePage, {
    announce: (words: string) => void said.push(words),
    onComputers: () => void said.push("Computers"),
    focusTitle: () => void focused++,
  });
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: page }));
  });
}
beforeEach(() => {
  said.length = 0;
  focused = 0;
});
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = undefined;
  vi.useRealTimers();
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown!.root);
const all = (test: (node: Instance) => boolean) => shown!.root.findAll(test);
const nameOf = (node: Instance) => String(node.props["aria-label"] ?? textOf(node));
const buttons = () => all((node) => node.type === "button").map(nameOf);
const trigger = { focus() {}, getBoundingClientRect: () => ({ right: 700, bottom: 200 }) };
/** Presses the last button of this name: in the sheet while one is open. */
const press = (label: string) =>
  act(async () => {
    const found = all((node) => node.type === "button" && nameOf(node) === label).at(-1);
    if (found === undefined) throw new Error(`No ${label} among: ${buttons().join(", ")}`);
    // A button that sends a form has no press of its own.
    if (found.props.type === "submit")
      return void all((node) => node.type === "form").at(-1)!.props.onSubmit!({
        preventDefault() {},
      });
    found.props.onClick?.({ currentTarget: trigger });
  });
const type = (at: number, value: string) =>
  act(async () => {
    all((node) => node.type === "input" && node.props.className === "input")[at]!.props.onChange!({
      target: { value },
    });
  });
const pick = (label: string) =>
  act(async () => {
    all((node) => node.type === "input" && node.props["aria-label"] === label)[0]!.props.onChange!(
      {},
    );
  });
const sent = (kind: BridgeCommand["type"]) => asked.filter((command) => command.type === kind);
const sheets = () => all((node) => node.type === "dialog").map((node) => node.props["data-testid"]);
const LINK = "clawtrate://pair?host=mac.example.com&code=MADEUPCODEABCDEFGHIJ";
const made = (personId: string, more: object = {}) => ({
  kind: "made",
  link: LINK,
  expiresAtMs: Date.now() + 300_000,
  codeId: `code-${personId}`,
  personId,
  ...more,
});

it("#3617: no build shows Settings › People", () => {
  expect(PEOPLE).toBe(false);
});

it("#3617: everyone is listed with their role and devices, and only an Owner changes someone, never the original owner", async () => {
  await open(listed([OWNER, SAM, KIT, NOOR]));
  expect(
    all((node) => node.props["data-testid"] === "person" && typeof node.type === "string").map(
      textOf,
    ),
  ).toEqual([
    "You OwnerNo devices",
    "Sam MemberSam's iPhoneAdd a device",
    "Kit ManagerNo devicesAdd a device",
    "Noor OwnerStudio, iPadAdd a device",
  ]);
  expect(buttons().filter((name) => /^(Add|More)/.test(name))).toEqual([
    "Add a device for Sam",
    "More for Sam",
    "Add a device for Kit",
    "More for Kit",
    "Add a device for Noor",
    "More for Noor",
  ]);
  await press("More for Sam");
  expect(all((node) => node.type === "menu").map(textOf)).toEqual(["Change roleRemove"]);
});

it("#3617: another Owner's own row has Add a device and the original owner's has none", async () => {
  const rows = () =>
    all((node) => node.props["data-testid"] === "person" && typeof node.type === "string").map(
      (row) => [
        textOf(row).split(" ")[0],
        row
          .findAll((node) => node.type === "button")
          .map(textOf)
          .filter(Boolean),
      ],
    );
  const { you: _you, ...owner } = OWNER;
  await open(listed([owner, { ...NOOR, you: true }]), { personCode: made("noor") });
  expect(rows()).toEqual([
    ["Robin", []],
    ["You", ["Add a device"]],
  ]);
  await press("Add a device of yours");
  expect(sent("personCode")).toEqual([{ type: "personCode", person: { personId: "noor" } }]);
  expect(text()).toContain("Another device of yours");
  await act(() => shown!.unmount());
  await open(listed([OWNER, NOOR]));
  expect(rows()).toEqual([
    ["You", []],
    ["Noor", ["Add a device"]],
  ]);
});

it("#3617: another Owner adds a device of their own and changes the others but not themselves, and a Manager adds one for themselves alone", async () => {
  const { you: _you, ...owner } = OWNER;
  await open(listed([owner, SAM, { ...NOOR, you: true }]));
  expect(buttons().filter((name) => /^(Add|More)/.test(name))).toEqual([
    "Add a device for Sam",
    "More for Sam",
    "Add a device of yours",
  ]);
  expect(text()).toContain("Robin Owner");
  await act(() => shown!.unmount());
  const may = { invites: ["member" as const], change: false };
  const people = [owner, SAM, { ...KIT, you: true as const, addsDevice: true as const }];
  await open(listed([], { may, people }));
  expect(buttons().filter((name) => /^(Add|More)/.test(name))).toEqual(["Add a device of yours"]);
  await press("Invite someoneThey can use your bots, with their own code.");
  // A Manager invites Members only, and the accounts are the owner's by name.
  expect(
    all((node) => node.props.type === "radio").map((node) => node.props["aria-label"]),
  ).toEqual(["Member"]);
  expect(text()).toContain("Robin's connected accounts don't work in chats they write in.");
});

it("#3617: the first invite asks which routines are the owner's and for their name, and says how many devices aren't marked", async () => {
  const schedule = {
    kind: "every",
    everyMs: 3_600_000,
    expr: null,
    tz: null,
    at: null,
    name: null,
  };
  const routines = ["Digest", "Water"].map((name) => ({
    ...{ id: name, botId: "ada", name, schedule },
    mark: `${name}-1`,
  }));
  const { name: _name, ...unnamed } = OWNER;
  await open(listed([unnamed], { unmarked: 2 }), {
    listUnclaimedRoutines: { kind: "listed", routines },
    claimRoutine: { kind: "done" },
    setOwnerName: { kind: "done" },
    personCode: made("p1"),
  });
  // With nobody else there is nobody to list.
  expect(buttons()).toEqual(["Invite someoneThey can use your bots, with their own code."]);
  await press("Invite someoneThey can use your bots, with their own code.");
  expect(sheets()).toEqual(["people-routines"]);
  await act(async () => {
    all((node) => node.props.type === "checkbox")[0]!.props.onChange!({});
  });
  await press("Continue");
  expect(sent("claimRoutine")).toEqual([
    { type: "claimRoutine", routineId: "Digest", mark: "Digest-1" },
  ]);
  expect(sheets()).toEqual(["people-invite"]);
  expect(text()).toContain(
    "2 devices here aren't marked as yours. Once someone joins, they can read but not write.",
  );
  await press("Mark them in Computers");
  expect(said).toEqual(["Computers"]);
  await press("Make a code");
  expect(text()).toContain("Add their name.");
  await type(0, "Sam");
  await press("Make a code");
  expect(text()).toContain("Add your name.");
  await type(1, "sam");
  await press("Make a code");
  expect(text()).toContain("Someone here already has that name.");
  expect(sent("setOwnerName")).toEqual([]);
  await type(1, "Robin");
  expect(text()).toContain("Sam can read every bot, chat and file here");
  await press("Make a code");
  expect(sent("setOwnerName")).toEqual([{ type: "setOwnerName", name: "Robin" }]);
  expect(sent("personCode")).toEqual([
    { type: "personCode", person: { name: "Sam", role: "member" } },
  ]);
  expect(sheets()).toEqual(["people-code"]);
  expect(text()).toContain("Give this to Sam yourself.");
});

it("#3617: one unmarked device is said as one, and nothing is said once all are marked", async () => {
  await open(listed([OWNER], { unmarked: 1 }));
  await press("Invite someoneThey can use your bots, with their own code.");
  expect(text()).toContain(
    "1 device here isn't marked as yours. Once someone joins, it can read but not write.",
  );
  expect(buttons()).toContain("Mark it in Computers");
  await act(() => shown!.unmount());
  await open(listed([OWNER]));
  await press("Invite someoneThey can use your bots, with their own code.");
  expect(sheets()).toEqual(["people-invite"]);
  expect(text()).not.toMatch(/marked/);
});

it("#3617: an invite and a change of role say what a Manager and an Owner can have a bot do, and what a Member can ask it", async () => {
  const member = "can read every bot, chat and file here, and ask a bot for anything it can read.";
  const manager =
    "can read every bot, chat and file here, and have a bot run any command and change any file on this computer.";
  const owner =
    "can read every bot, chat and file here, and have a bot do anything on this computer.";
  await open(listed([OWNER, SAM]));
  await press("Invite someoneThey can use your bots, with their own code.");
  expect(text()).toContain(`They ${member}`);
  await pick("Manager");
  expect(text()).toContain(`They ${manager}`);
  await type(0, "Ana");
  expect(text()).toContain(`Ana ${manager}`);
  await pick("Owner");
  expect(text()).toContain(`Ana ${owner}`);
  await pick("Member");
  expect(text()).toContain(`Ana ${member}`);
  await press("Close");
  await press("More for Sam");
  await press("Change role");
  expect(text()).not.toContain("Sam can read");
  await pick("Manager");
  expect(text()).toContain(`Sam ${manager}`);
  await pick("Owner");
  expect(text()).toContain(`Sam ${owner}`);
});

it("#3617: an Owner is made only after one more question, which says what an Owner can do and whose the accounts stay, by an invite and by a change", async () => {
  const line =
    "can then invite and remove people, change every bot, and have a bot do anything on this computer that you can. Clawtrate still uses your connected accounts only for you.";
  await open(listed([OWNER, SAM]), { personCode: made("p1"), setPersonRole: { kind: "done" } });
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Ana");
  await pick("Owner");
  await press("Make a code");
  expect(sheets()).toEqual(["people-invite", "people-owner"]);
  expect(text()).toContain(`Make Ana an Owner?Ana ${line}`);
  await press("Cancel");
  expect(sent("personCode")).toEqual([]);
  await press("Make a code");
  await press("Make an Owner");
  expect(sent("personCode")).toEqual([
    { type: "personCode", person: { name: "Ana", role: "owner" } },
  ]);
  await press("Close");
  await press("More for Sam");
  await press("Change role");
  await pick("Owner");
  await press("Change role");
  expect(text()).toContain(`Make Sam an Owner?Sam ${line}`);
  expect(sent("setPersonRole")).toEqual([]);
  await press("Make an Owner");
  expect(sent("setPersonRole")).toEqual([
    { type: "setPersonRole", personId: "sam", role: "owner" },
  ]);
  expect(said).toEqual(["Sam is an Owner now."]);
  expect(sheets()).toEqual([]);
});

it("#3617: making a role smaller says what stops, and a change that is refused says why and keeps the choice", async () => {
  const reason = "That person isn't here any more.";
  await open(listed([OWNER, KIT]), { setPersonRole: { kind: "refused", reason } });
  await press("More for Kit");
  await press("Change role");
  expect(text()).not.toContain("stops at once");
  await pick("Member");
  expect(text()).toContain("Anything Kit started that can't ask first stops at once.");
  await press("Change role");
  expect(sheets()).toEqual(["people-role"]);
  expect(text()).toContain(reason);
  expect(buttons()).toContain("Try again");
  expect(
    all((node) => node.props.type === "radio" && node.props.checked === true)[0]!.props[
      "aria-label"
    ],
  ).toBe("Member");
});

it("#3617: a code's sheet says who joined and on what, and Remove from there asks first", async () => {
  await open(listed([OWNER]), { personCode: made("p1"), removePerson: { kind: "done" } });
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  expect(text()).toContain("on the same Wi-Fi as this Mac.");
  expect(text()).toContain("Waiting for Sam");
  await reads(listed([OWNER, { ...SAM, id: "p1" }]));
  expect(text()).toContain("Sam joined as a Member");
  expect(text()).toContain("On Sam's iPhone. If that isn't Sam, remove them.");
  await press("Remove");
  expect(sent("removePerson")).toEqual([]);
  expect(text()).toContain("Remove Sam?");
  answers.listPeople = listed([OWNER]);
  await press("Remove");
  expect(sent("removePerson")).toEqual([{ type: "removePerson", personId: "p1" }]);
  expect(said).toEqual(["Sam was removed."]);
  expect(text()).not.toContain("joined");
  expect(focused).toBe(1);
  expect(sheets()).toEqual([]);
});

it("#3617: a code whose sheet was closed is shown again from its row, and the page says who joined meanwhile until OK", async () => {
  await open(listed([OWNER]), { personCode: made("p1") });
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  await press("Close");
  const invites = [
    {
      codeId: "code-p1",
      expiresAt: Date.now() + 300_000,
      personId: "p1",
      name: "Sam",
      role: "member" as const,
      mine: true as const,
    },
  ];
  await reads(listed([OWNER], { invites }));
  const row = buttons().find((name) => name.startsWith("Invite someoneSam's code works until"));
  await press(row!);
  expect(sent("personCode")).toHaveLength(1);
  expect(text()).toContain("Give this to Sam yourself.");
  await press("Close");
  await reads(listed([OWNER, { ...SAM, id: "p1" }]));
  expect(text()).toContain("Sam joined as a Member, on Sam's iPhone.");
  await press("OK");
  expect(text()).not.toContain("Sam joined");
  expect(focused).toBe(1);
});

it("#3617: a code made in another window can't be shown here, and one that ran out gives way to a new one", async () => {
  const invites = [
    {
      codeId: "elsewhere",
      expiresAt: Date.now() + 300_000,
      personId: "p9",
      name: "Sam",
      role: "member" as const,
      mine: true as const,
    },
  ];
  vi.useFakeTimers({ now: Date.now(), toFake: ["setTimeout", "clearTimeout", "Date"] });
  await open(listed([OWNER], { invites }), { personCode: made("p1") });
  await press(buttons().find((name) => name.startsWith("Invite someone"))!);
  expect(text()).toContain("This code was made in another window. It works once, until");
  expect(sent("personCode")).toEqual([]);
  await press("Make a new code");
  expect(sent("personCode")).toEqual([
    {
      type: "personCode",
      person: { name: "Sam", role: "member" },
      instead: "elsewhere",
    },
  ]);
  await act(async () => void vi.advanceTimersByTime(300_001));
  expect(text()).toContain("This code has expired.");
  await press("Make a new code");
  expect(sent("personCode").at(-1)).toMatchObject({ instead: "code-p1" });
});

it("#3617: a code is taken back with Cancel code, which closes its sheet and leaves its row as before", async () => {
  await open(listed([OWNER, SAM, { ...NOOR, you: true }]), { cancelPersonCode: { kind: "done" } });
  const invite = async () => {
    answers.personCode = made("p1");
    await press("Invite someoneThey can use your bots, with their own code.");
    await type(0, "Ana");
    await press("Make a code");
  };
  const starts: [string, () => Promise<void>][] = [
    ["p1", invite],
    ["sam", () => press("Add a device for Sam")],
    ["noor", () => press("Add a device of yours")],
  ];
  for (const [id, start] of starts) {
    answers.personCode = made(id);
    await start();
    expect(sheets(), id).toEqual(["people-code"]);
    await press("Cancel code");
    expect(sent("cancelPersonCode").at(-1)).toEqual({
      type: "cancelPersonCode",
      codeId: `code-${id}`,
    });
    expect(sheets(), id).toEqual([]);
    expect(buttons()).toContain("Invite someoneThey can use your bots, with their own code.");
    // Asked for again, there is a new one.
    const before = sent("personCode").length;
    await start();
    expect(sent("personCode"), id).toHaveLength(before + 1);
    await press("Cancel code");
  }
});

it("#3617: a code that couldn't be cancelled stays with why, and one used meanwhile says who joined", async () => {
  await open(listed([OWNER]), {
    personCode: made("p1"),
    cancelPersonCode: { kind: "failed" },
  });
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  await press("Cancel code");
  expect(sheets()).toEqual(["people-code"]);
  expect(text()).toContain(
    "Couldn't cancel this code. It may still work. Press Cancel code again.",
  );
  answers.cancelPersonCode = { kind: "refused", reason: "That code isn't open any more." };
  answers.listPeople = listed([OWNER, { ...SAM, id: "p1" }]);
  await press("Cancel code");
  expect(text()).toContain("Sam joined as a Member");
  expect(buttons()).toContain("Remove");
  // One that only ran out in between is as good as cancelled.
  await press("Done");
  answers.listPeople = listed([OWNER]);
  answers.personCode = made("p2");
  await reads(listed([OWNER]));
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  await press("Cancel code");
  expect(sheets()).toEqual([]);
});

it("#3617: another device for someone keeps their role and names the device that came", async () => {
  const host = ["studio", "example", "ts", "net"].join(".");
  await open(listed([OWNER, SAM]), { personCode: made("sam", { host }) });
  await press("Add a device for Sam");
  expect(sent("personCode")).toEqual([{ type: "personCode", person: { personId: "sam" } }]);
  expect(text()).toContain("Give this to Sam yourself. Sam stays a Member.");
  expect(text()).toContain(`It leads to ${host}, a Tailscale name.`);
  const devices = [...SAM.devices, { id: "d9", name: "Sam's PC" }];
  await reads(listed([OWNER, { ...SAM, devices }]));
  expect(text()).toContain("Sam's PC is connected");
  expect(text()).toContain("If that isn't Sam's, remove it in Settings › Computers.");
});

it("#3617: with the engine away the last list stays and nothing on it can be pressed, and a list that can't be read says so", async () => {
  await open(listed([OWNER, SAM]));
  await set({ connection: { ...state.connection, status: "reconnecting" } });
  expect(text()).toContain("Sam Member");
  // Off, and still there for the keyboard.
  expect(all((node) => node.type === "button" && node.props.disabled === true)).toEqual([]);
  const off = all((node) => node.type === "button" && node.props["aria-disabled"] === true);
  expect(off.map(nameOf)).toEqual([
    "Add a device for Sam",
    "More for Sam",
    "Invite someoneThey can use your bots, with their own code.",
  ]);
  await press("Add a device for Sam");
  await press("More for Sam");
  expect(all((node) => node.type === "menu")).toEqual([]);
  await press("Invite someoneThey can use your bots, with their own code.");
  expect(sheets()).toEqual([]);
  // One that can't be read again leaves the one there was.
  await set({ connection: { ...state.connection, status: "connected" } });
  await reads({ kind: "failed" });
  expect(text()).toContain("Sam Member");
  await act(() => shown!.unmount());
  await open({ kind: "failed" });
  expect(text()).toContain("Clawtrate couldn't read who uses your bots.");
  answers.listPeople = listed([OWNER, SAM]);
  await press("Try again");
  expect(text()).toContain("Sam Member");
});

it("#3617: opened while the engine is away, the page says who uses the bots can't be read, until it can", async () => {
  await open(listed([OWNER, SAM]), {}, "reconnecting");
  expect(text()).toBe("Can't reach this Mac, so who uses your bots can't be read now.");
  await set({ connection: { ...state.connection, status: "connected" } });
  expect(text()).toContain("Sam Member");
  expect(text()).not.toContain("Can't reach");
});

describe("#5951: opened before the engine has named its computer", () => {
  const { computer: _, ...unnamed } = initialState.connection;
  const line = (computer: string) =>
    `Can't reach ${computer}, so who uses your bots can't be read now.`;
  /** The page on `platform`, with what the host passes on. */
  const on = async (
    platform: "darwin" | "win32" | "linux",
    more: Partial<ClawtrateState["connection"]> = {},
  ) => {
    const setup = { platform } as NonNullable<HostInfo["setup"]>;
    await open(listed([OWNER, SAM]), {}, "connecting", { setup });
    await set({ connection: { ...unnamed, status: "connecting", engine: true, ...more } });
    const said = text();
    await act(() => shown!.unmount());
    return said;
  };
  // Another computer listed: the host then says this one's name too, as far as it knows it.
  const listing = { otherComputer: { name: "office", host: "office", here: "this computer" } };
  const beside = { otherComputer: { ...listing.otherComputer, current: false } };

  it("#5951: a PC reads this PC, alone and with another computer listed", async () => {
    expect(await on("win32")).toBe(line("this PC"));
    expect(await on("win32", beside)).toBe(line("this PC"));
  });

  it("#5951: a Mac reads this Mac, alone and with another computer listed", async () => {
    expect(await on("darwin")).toBe(line("this Mac"));
    expect(await on("darwin", beside)).toBe(line("this Mac"));
  });

  it("#5951: another computer in use keeps its own name, and another system says this computer", async () => {
    const current = { otherComputer: { ...listing.otherComputer, current: true } };
    expect(await on("win32", { computer: "office", ...current })).toBe(line("office"));
    expect(await on("linux")).toBe(line("this computer"));
  });
});

it("#3617: a code the engine ended is shown as good no more, in its sheet or by its row", async () => {
  await open(listed([OWNER, SAM]), { personCode: made("sam") });
  const own = { codeId: "code-sam", personId: "sam", mine: true as const };
  const invites = [{ ...own, expiresAt: Date.now() + 300_000 }];
  await press("Add a device for Sam");
  await reads(listed([OWNER, SAM], { invites }));
  expect(text()).toContain("It works once, until");
  await press("Close");
  await press("Add a device for Sam");
  // Still open, it is the same one.
  expect(sent("personCode")).toHaveLength(1);
  await press("Close");
  await reads(listed([OWNER, { ...SAM, role: "manager" }]));
  answers.personCode = { ...made("sam"), codeId: "code-next" };
  await press("Add a device for Sam");
  expect(sent("personCode")).toHaveLength(2);
  expect(text()).toContain("It works once, until");
  await reads(listed([OWNER, SAM]));
  expect(text()).toContain("This code has expired.");
  await press("Make a new code");
  expect(sent("personCode").at(-1)).toMatchObject({ instead: "code-next" });
});

it("#3617: a list asked for before a code was made doesn't end it", async () => {
  await open(listed([OWNER, SAM]), { personCode: made("sam") });
  const late = Promise.withResolvers<PeopleRead>();
  answers.listPeople = late.promise;
  await set({ people: (state.people ?? 0) + 1 });
  await press("Add a device for Sam");
  await act(async () => late.resolve(listed([OWNER, SAM])));
  expect(text()).toContain("It works once, until");
});

it("#3617: a code for someone's device made before this window was loaded again is shown as made in another", async () => {
  const invites = [
    { codeId: "before", personId: "sam", expiresAt: Date.now() + 300_000, mine: true as const },
    // Another Owner's isn't this person's to take the place of.
    { codeId: "noors", personId: "kit", expiresAt: Date.now() + 300_000 },
  ];
  await open(listed([OWNER, SAM, KIT], { invites }), { personCode: made("sam") });
  await press("Add a device for Sam");
  expect(text()).toContain("This code was made in another window. It works once, until");
  expect(sent("personCode")).toEqual([]);
  await press("Make a new code");
  expect(sent("personCode")).toEqual([
    { type: "personCode", person: { personId: "sam" }, instead: "before" },
  ]);
  await press("Close");
  await press("Add a device for Kit");
  expect(sent("personCode").at(-1)).toEqual({ type: "personCode", person: { personId: "kit" } });
});

it("#3617: a code made after its sheet was closed opens nothing, and waits in its row", async () => {
  await open(listed([OWNER, KIT]));
  const sams = Promise.withResolvers<unknown>();
  answers.personCode = sams.promise;
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  await press("Close");
  const kits = Promise.withResolvers<unknown>();
  answers.personCode = kits.promise;
  await press("Add a device for Kit");
  await act(async () => sams.resolve(made("p1")));
  expect(text()).toContain("Another device for Kit");
  expect(text()).toContain("Making a code…");
  // Closed and opened again, the sheet still gets the one that was on its way.
  await press("Close");
  await press("Add a device for Kit");
  expect(sent("personCode")).toHaveLength(2);
  await act(async () => kits.resolve(made("kit")));
  expect(text()).toContain("Give this to Kit yourself.");
  await press("Close");
  const own = { codeId: "code-p1", personId: "p1", name: "Sam", role: "member" as const };
  const invites = [{ ...own, expiresAt: Date.now() + 300_000, mine: true as const }];
  await reads(listed([OWNER, KIT], { invites }));
  expect(sheets()).toEqual([]);
  await press(buttons().find((name) => name.startsWith("Invite someoneSam's code works until"))!);
  expect(text()).toContain("Give this to Sam yourself.");
});

it("#3617: where no other device can reach the engine, a code's sheet says what to check", async () => {
  await open(listed([OWNER, SAM]), { personCode: { kind: "no-way-in" } });
  await press("Add a device for Sam");
  expect(text()).toContain(
    "Your other devices can't reach this Mac yet. Check that Tailscale is on and signed in on this Mac, then press Try again.",
  );
  expect(buttons()).toContain("Try again");
});

it("#3617: a role changed elsewhere while the sheet is open is what Change role goes by", async () => {
  await open(listed([OWNER, SAM]), { setPersonRole: { kind: "done" } });
  const checked = () =>
    all((node) => node.props.type === "radio" && node.props.checked === true).map(
      (node) => node.props["aria-label"],
    );
  await press("More for Sam");
  await press("Change role");
  await reads(listed([OWNER, { ...SAM, role: "manager" }]));
  expect(checked()).toEqual(["Manager"]);
  await pick("Member");
  expect(text()).toContain("Anything Sam started that can't ask first stops at once.");
  await press("Change role");
  expect(sent("setPersonRole")).toEqual([
    { type: "setPersonRole", personId: "sam", role: "member" },
  ]);
});

it("#3617: routines that couldn't be taken leave Try again", async () => {
  const schedule = { kind: "every", everyMs: 1, expr: null, tz: null, at: null, name: null };
  const routines = [{ id: "r1", botId: "ada", name: "Digest", schedule, mark: "1" }];
  await open(listed([OWNER]), {
    listUnclaimedRoutines: { kind: "listed", routines },
    claimRoutine: { kind: "failed" },
  });
  await press("Invite someoneThey can use your bots, with their own code.");
  await press("Select all");
  await press("Continue");
  expect(text()).toContain("Couldn't save which are yours. Press Try again.");
  answers.claimRoutine = { kind: "done" };
  await press("Try again");
  expect(sheets()).toEqual(["people-invite"]);
});

it("#3617: a routine that changed while the owner chose shows as it is now, to be chosen again, and the others stay chosen", async () => {
  const schedule = { kind: "every", everyMs: 1, expr: null, tz: null, at: null, name: null };
  const routine = (id: string, name: string, mark = "1") => ({
    ...{ id, botId: "ada", name, schedule, mark },
  });
  const list = (...routines: ReturnType<typeof routine>[]) => ({ kind: "listed", routines });
  const REFUSED = { kind: "refused", reason: "the routine has changed since." };
  const AGAIN = "This changed while you were choosing. Choose again.";
  const chosen = () =>
    all((node) => node.props.type === "checkbox").map(({ props }) => props.checked);
  await open(listed([OWNER]), {
    listUnclaimedRoutines: list(routine("r1", "Digest"), routine("r2", "Water")),
    claimRoutine: REFUSED,
  });
  await press("Invite someoneThey can use your bots, with their own code.");
  await press("Select all");
  answers.listUnclaimedRoutines = list(routine("r1", "News", "2"), routine("r2", "Water"));
  await press("Continue");
  expect(text()).toContain(AGAIN);
  expect(text()).toContain("News");
  expect(text()).not.toContain("Digest");
  expect(chosen()).toEqual([false, true]);
  // It goes on with what is chosen now, by its mark now.
  await act(async () => {
    all((node) => node.props.type === "checkbox")[0]!.props.onChange!({});
  });
  answers.claimRoutine = { kind: "done" };
  await press("Continue");
  expect(sent("claimRoutine").slice(1)).toEqual([
    { type: "claimRoutine", routineId: "r1", mark: "2" },
    { type: "claimRoutine", routineId: "r2", mark: "1" },
  ]);
  expect(sheets()).toEqual(["people-invite"]);
});

it.each([
  ["still as it was shown says the engine's reason", "1", "This routine belongs to Kit."],
  ["whose list can't be read again leaves Try again", null, "Couldn't save which are yours."],
])("#3617: a refused routine %s", async (_, mark, words) => {
  const schedule = { kind: "every", everyMs: 1, expr: null, tz: null, at: null, name: null };
  const routines = [{ id: "r1", botId: "ada", name: "Digest", schedule, mark: "1" }];
  await open(listed([OWNER]), {
    listUnclaimedRoutines: { kind: "listed", routines },
    claimRoutine: { kind: "refused", reason: "This routine belongs to Kit." },
  });
  await press("Invite someoneThey can use your bots, with their own code.");
  await press("Select all");
  if (mark === null) answers.listUnclaimedRoutines = { kind: "failed" };
  await press("Continue");
  expect(text()).toContain(words);
  expect(buttons()).toContain("Try again");
});

it("#3617: the bots others deleted stand at the foot of People", async () => {
  const bots = [{ id: 1, name: "Otto", at: Date.now(), forGood: true, by: "Sam" }];
  await open(listed([OWNER, SAM]), { listDeletedBots: { bots } });
  expect(text()).toMatch(/Invite someone.*Deleted bots.*Sam deleted Otto for good today at/);
});

it("#3617: this Mac is named as elsewhere in the app, and by its network name only for a phone on its Wi-Fi", async () => {
  await open(listed([OWNER, SAM]), {
    ...{ personCode: made("sam"), cancelPersonCode: { kind: "done" } },
  });
  // This Mac's background engine: the app is no owner of it, and makes its key again all the same.
  await set({
    connection: {
      ...state.connection,
      gatewayName: "Studio.local",
      scopes: ["read", "operate", "manage"],
      backgroundEngine: { state: "open", app: "on" } as never,
    },
  });
  await press("Add a device for Sam");
  expect(text()).toContain("on the same Wi-Fi as Studio.");
  answers.personCode = { kind: "no-key", why: "gone" };
  await press("Cancel code");
  await press("Add a device for Sam");
  expect(text()).toContain("This computer lost the key your devices check.");
  expect(buttons()).toContain("Make a new key");
  expect(text()).not.toContain("clawtrate-engine");
  await press("Close");
  await set({ connection: { ...state.connection, status: "reconnecting" } });
  expect(text()).not.toContain("Studio");
});

it("#7445: a code for someone on a computer over SSH has its lost key made again there, and on one joined with a code the command is behind Other ways", async () => {
  const LOST = "Studio lost the key your devices check.";
  await open(listed([OWNER, SAM]), {
    ...{ personCode: { kind: "no-key", why: "gone" }, machineConnectAgain: { state: "done" } },
  });
  const { machine: _machine, ...there } = {
    ...state.connection,
    computer: "Studio",
    otherComputer: { name: "Studio", host: "studio", current: true, here: "this Mac" },
    scopes: ["read", "operate", "manage"],
  };
  await set({ connection: there });
  await press("Add a device for Sam");
  expect(text()).toContain(LOST);
  expect(buttons()).not.toContain("Make a new key");
  expect(all((node) => node.type === "details").map(textOf)).toEqual([
    expect.stringContaining("clawtrate-engine pair --new-key"),
  ]);
  const kept = { name: "Studio", current: true, revoked: false, removal: null };
  await set({ connection: { ...there, machine: { kept, run: null } } });
  expect(text()).toContain(LOST);
  expect(text()).not.toContain("clawtrate-engine");
  await press("Make a new key");
  expect(text()).toContain("Make a new key on Studio?");
  expect(sent("machineConnectAgain")).toEqual([]);
  answers.personCode = made("sam");
  await press("Make a new key");
  expect(sent("machineConnectAgain")).toEqual([expect.objectContaining({ newKey: true })]);
  expect(sent("personCode")).toHaveLength(2);
  expect(text()).not.toContain(LOST);
});

it("#5752: a code for someone keeps Try again as the main button while the key can't be read, and says that it tried", async () => {
  const unreadable = { kind: "no-key", why: "unreadable" } as const;
  const words = "Clawtrate can't read the key your devices check.";
  const AGAIN = `Tried again, with the same result. ${words}`;
  await open(listed([OWNER, SAM]), { personCode: unreadable });
  const main = () =>
    all((node) => node.type === "button" && node.props["data-variant"] === "primary").map(nameOf);
  await press("Add a device for Sam");
  expect(text()).toContain(words);
  expect(text()).not.toContain(AGAIN);
  expect(main()).toEqual(["Try again"]);
  // The button stays while it asks, so the keyboard does too, and asks for nothing more.
  const again = Promise.withResolvers<unknown>();
  answers.personCode = again.promise;
  await press("Try again");
  expect(main()).toEqual(["Making a code…"]);
  await press("Making a code…");
  expect(sent("personCode")).toHaveLength(2);
  await act(async () => again.resolve(unreadable));
  expect(text()).toContain(AGAIN);
  expect(main()).toEqual(["Try again"]);
  // Make a new key asks first.
  await press("Make a new key");
  expect(text()).toContain("Make a new key?");
  expect(sent("engineKeyRenew")).toEqual([]);
  await press("Cancel");
  answers.personCode = made("sam");
  await press("Try again");
  expect(text()).toContain("Give this to Sam yourself.");
  await press("Close");
});

it("#5752: an invite's code tried again while the key can't be read says so in its form", async () => {
  await open(listed([OWNER]), { personCode: { kind: "no-key", why: "unreadable" } });
  await press("Invite someoneThey can use your bots, with their own code.");
  await type(0, "Sam");
  await press("Make a code");
  expect(text()).toContain("Clawtrate can't read the key your devices check.");
  expect(text()).not.toContain("Tried again");
  await press("Try again");
  expect(text()).toContain("Tried again, with the same result.");
  expect(sent("engineKeyRenew")).toEqual([]);
});
