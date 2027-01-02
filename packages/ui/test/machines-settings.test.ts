// Settings › Machines on the engine: a machine's state row follows its connection, for this Mac, a
// machine added over SSH and a computer added with a setup code; and a failed removal says what
// the frame says for its `at`. Every name is made up.
import {
  enforceState,
  initialState,
  MAX_KEPT_MACHINES,
  type BotHome,
  type ClawtrateState,
  type ClawtrateBridge,
  type ConnectionState,
  type EngineUpdateState,
  type FoundMachine,
  type HostInfo,
  type KeptMachineEntry,
  type MachineResult,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { PhoneCodeSheet } from "../src/PhoneCodeSheet.tsx";
import { removeFailed } from "../src/setup/machine-words.ts";
import {
  anotherLine,
  MachinePage,
  machineCode,
  MachinePhoneRow,
  machinesOf,
  hereIn,
  hereOffOf,
  phonesLineOf,
  refusalOf,
  removedSsh,
  RemoveSheet,
  stateOf,
  type Machine,
  type Refused,
} from "../src/setup/MachinesSection.tsx";
import { writeDraft } from "../src/kept-drafts.ts";
import { joinedWith } from "../src/ThisMacPhone.tsx";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

const base: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  serverVersion: "1.0.0",
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
};
const ENDED = {
  status: "error" as const,
  error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
};

/** The app on the machine added over SSH, as the host shows it. */
const onBox = (change: Partial<ConnectionState> = {}, revoked = false): ConnectionState => ({
  ...base,
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked, removal: null }, run: null },
  ...change,
});
/** The app on a computer added with a setup code. */
const onCode = (change: Partial<ConnectionState> = {}): ConnectionState => ({
  ...base,
  computer: "studio",
  otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
  ...change,
});

const machine = (connection: ConnectionState, found: FoundMachine[] = []) =>
  machinesOf(connection, found)[0]!;

/** A machine's page, as drawn. */
function page(
  connection: ConnectionState,
  shown: Machine = machine(connection),
  botHomes?: BotHome[],
  bots?: ClawtrateState["bots"],
  platform: "darwin" | "win32" = "darwin",
  engineUpdate?: ClawtrateState["engineUpdate"],
) {
  const { gatewayId, target, connectedAt } = connection;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", setup: { platform } } as HostInfo,
    getState: () => ({
      ...initialState,
      connection,
      engineUpdate,
      botHomes,
      bots: bots ?? [],
      discovery: {
        ...initialState.discovery,
        botsRead: bots ? { gatewayId, target, connectedAt } : null,
      },
    }),
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(MachinePage, {
        machine: shown,
        connection,
        here: connection.computer === "this PC" ? "this PC" : "this Mac",
        hereState: null,
        other: shown.kind === "here" ? null : (connection.otherComputer ?? null),
        onDetails: null,
        pages: { open: () => {} },
        onRemove: () => {},
        onConnectAgain: () => {},
        onInstall: () => {},
        onTurnedAway: () => {},
        onGone: () => {},
        onClose: () => {},
        phoneAsk: 0,
        onPhoneAsked: () => {},
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

it("#5505: only the connected computer in use can check its engine for updates", () => {
  const live = page(onBox());
  expect(live).toContain("Engine 1.0.0");
  expect(live).toContain("Check for updates");
  for (const closed of [
    { onlyReads: true },
    { cantRunComputer: true },
    { canManage: false },
  ] as const) {
    const restricted = page(onBox(closed));
    expect(restricted).toContain("Engine 1.0.0");
    expect(restricted).not.toContain("Check for updates");
  }
  expect(page(onBox({ status: "reconnecting" }))).not.toContain("Engine 1.0.0");
  const away = { ...machine(onBox()), current: false, engineVersion: "0.9.0" };
  const other = page(base, away);
  expect(other).toContain("Engine 0.9.0");
  expect(other).not.toMatch(/1\.0\.0|Check for updates/);
  expect(page(base, { ...away, state: "offline" })).not.toContain("Engine 0.9.0");
});

it("#5505: a failed check opens Updates for other ways unless checking again can help", () => {
  const connection = onBox();
  const draw = (reason: "not-available" | "not-supported" | "no-feed" | "not-packaged") =>
    page(connection, machine(connection), undefined, undefined, "darwin", {
      phase: "failed",
      reason,
    });
  for (const reason of ["not-available", "not-supported", "not-packaged"] as const) {
    const html = draw(reason);
    expect(html).toContain("View updates");
    expect(html).not.toContain("Check for updates");
  }
  expect(draw("no-feed")).toContain("Check for updates");
});

it("#5505: a paired manager sees computer use on this Mac's background engine alone or beside the app", () => {
  const manager = {
    ...base,
    scopes: ["read", "operate", "manage"],
    backgroundEngine: { state: "open", app: "on" } as const,
  };
  const bots = [{ id: "pip", name: "Pip", canUseMac: true }] as ClawtrateState["bots"];
  const homes: BotHome[] = [
    {
      id: "local",
      name: "this Mac",
      kind: "code",
      current: true,
      thisMac: true,
      connected: true,
      gatewayId: "gw",
      bots,
      tasksByBot: {},
    },
  ];
  const beside = onCode({
    scopes: manager.scopes,
    backgroundEngine: { state: "open", app: "beside" },
  });
  const draw = (connection: ConnectionState, list?: BotHome[]) =>
    page(connection, machinesOf(connection, [], "darwin", list)[0]!, list, bots);
  expect(draw(manager)).toContain("Computer use");
  expect(draw(beside, homes)).toContain("Computer use");
  expect(draw(beside)).not.toContain("Computer use");
  for (const restricted of [{ onlyReads: true }, { cantRunComputer: true }] as const) {
    expect(draw({ ...manager, ...restricted })).not.toContain("Computer use");
    expect(draw({ ...beside, ...restricted }, homes)).not.toContain("Computer use");
  }
});

it("#5505: only this Mac shows which bots may start a session without asking", () => {
  const mac = { ...base, macComputer: true, scopes: ["owner", "manage"] };
  const bots = [
    { id: "pip", name: "Pip", canUseMac: true },
    { id: "otto", name: "Otto", canUseMac: false },
  ] as ClawtrateState["bots"];
  const draw = (connection: ConnectionState) =>
    page(connection, machine(connection), undefined, bots);
  const html = draw(mac);
  expect(html).toContain("1 bot can start a session without asking.");
  expect(html.indexOf("Computer use")).toBeLessThan(html.indexOf("Phones and other computers"));
  expect(page(mac, machine(mac), undefined, [bots[1]!])).toContain("Ask every time");
  expect(page(mac)).not.toContain("Computer use");
  expect(draw(onBox({ macComputer: true }))).not.toContain("Computer use");
  expect(draw({ ...mac, scopes: ["manage"] })).not.toContain("Computer use");
  expect(draw({ ...mac, onlyReads: true })).not.toContain("Computer use");
  expect(page(mac, machine(mac), undefined, bots, "win32")).not.toContain("Computer use");
});

it("#7046: this Mac's page counts the tasks allowed on their own, in Computer use's words", () => {
  const mac = { ...base, macComputer: true, macTaskAccess: true, scopes: ["owner", "manage"] };
  const old = (key: string) => ({ key, title: key, createdAt: 1_000 });
  const pip = { id: "pip", name: "Pip", canUseMac: false, settledMac: [old("a")] };
  const otto = { id: "otto", name: "Otto", canUseMac: false };
  const draw = (bots: object[], connection: ConnectionState = mac) =>
    page(connection, machine(connection), undefined, bots as ClawtrateState["bots"]);
  expect(draw([pip, otto])).toContain("Asks, except in 1 task<");
  expect(draw([pip, { ...otto, settledMac: [old("b"), old("c")] }])).toContain(
    "Asks, except in 3 tasks",
  );
  // A bot that goes ahead everywhere has no exception: only the others' tasks are named beside it.
  expect(draw([pip, { ...otto, canUseMac: true }])).toContain(
    "1 bot and 1 task can start a session without asking.",
  );
  expect(draw([{ ...pip, canUseMac: true }, otto])).toContain(
    "1 bot can start a session without asking.",
  );
  expect(draw([otto])).toContain("Ask every time");
  // An engine that says nothing of tasks: as before.
  expect(draw([otto], { ...mac, macTaskAccess: false })).toContain("Ask every time");
});

describe("a machine's state row", () => {
  it("this Mac: where its bots work, and no Remove", () => {
    const html = page(base);
    expect(html).toContain("Bots work while Clawtrate is open and this Mac is awake.");
    expect(html).not.toContain("Remove");
  });

  it("over SSH: connected over SSH or Tailscale, still connecting with Try now, not connected with Connect again", () => {
    expect(page(onBox())).toContain("Connected · over SSH");
    const tailnet: FoundMachine = {
      name: "homelab",
      names: ["homelab"],
      from: ["ssh", "tailscale"],
      windows: false,
      online: null,
    };
    expect(page(onBox(), machine(onBox(), [tailnet]))).toContain("Connected · over Tailscale");

    const trying = page(onBox({ status: "reconnecting", wait: { since: Date.now(), failed: 0 } }));
    expect(trying).toContain(">Connecting to homelab…<");
    expect(trying).not.toContain("Can't reach");
    expect(trying).toContain(">Try now<");
    expect(trying).not.toContain("Connected ·");

    // Let go there, by the engine's error or the host's word.
    for (const ended of [page(onBox(ENDED)), page(onBox({ status: "reconnecting" }, true))]) {
      expect(ended).toContain("This Mac is no longer connected to homelab");
      expect(ended).toContain("It was removed there, or went unused for 30 days.<");
      expect(ended).not.toContain("setup code");
      expect(ended).toContain(">Connect again<");
    }
    expect(page(onBox())).toContain(">Remove Clawtrate from homelab…<");

    // Kept, but not the one in use: nothing is known of its connection.
    const kept = machinesOf(
      {
        ...base,
        machine: {
          kept: { name: "homelab", current: false, revoked: false, removal: null },
          run: null,
        },
      },
      [],
    )[1]!;
    const idle = page(base, kept);
    expect(idle).toContain(">Not in use<");
    expect(idle).not.toContain("settings-card-dot");
  });

  it("#5680: not in use, one whose Install again stopped at a check has Try again and isn't said to be connecting; a connected one keeps Switch", () => {
    const check = {
      state: "ended",
      name: "homelab",
      key: 1,
      id: "lab",
      target: "homelab",
    } as const;
    const kept = { name: "homelab", current: false, revoked: true, removal: null };
    const connection: ConnectionState = {
      ...base,
      machine: { kept, list: [{ ...kept, id: "lab", target: "homelab", check }], run: null },
    };
    const lab = machinesOf(connection, [])[1]!;
    const stopped = page(connection, { ...lab, homeId: "lab", state: "ended" });
    expect(stopped).toContain("Tailscale's check for homelab ended");
    expect(stopped).toContain(">Try again<");
    expect(stopped).toContain(">Not connected<");
    expect(stopped).not.toContain("Connecting");

    const connected = page(connection, { ...lab, homeId: "lab", state: "connected" });
    expect(connected).toContain(">Switch<");
    expect(connected).not.toContain("Tailscale's check");
  });

  it("with a setup code: connected with a setup code, can't reach it, not connected with Paste a setup code", () => {
    expect(page(onCode())).toContain("Connected · with a setup code");
    expect(page(onCode({ status: "reconnecting" }))).toContain(">Try now<");
    const stopped = page(
      onCode({
        status: "error",
        error: { code: "MALFORMED", message: "", hint: null },
        wait: { since: Date.now(), failed: 0, stopped: true },
      }),
    );
    expect(stopped).toContain("Couldn't connect to studio.");
    expect(stopped).toContain("Remove it and add it again with a new setup code.");
    expect(stopped).not.toContain(">Try now<");
    expect(stopped).toContain(">Remove studio from this Mac…<");
    const ended = page(onCode(ENDED));
    expect(ended).toContain("This Mac is no longer connected to studio");
    expect(ended).toContain(
      "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
    );
    expect(ended).toContain(">Paste a setup code<");
    expect(page(onCode())).toContain(">Remove studio from this Mac…<");
  });

  it("lists where the bots live first, then the others", () => {
    expect(machinesOf(onBox(), []).map(({ kind, current }) => [kind, current])).toEqual([
      ["ssh", true],
      ["here", false],
    ]);
    // A machine kept after a failed removal is no longer in use, and shown as not connected.
    const kept = machinesOf(
      {
        ...base,
        machine: {
          kept: {
            name: "homelab",
            current: false,
            revoked: true,
            removal: { state: "remove-failed" },
          },
          run: null,
        },
      },
      [],
    );
    expect(kept.map(({ kind, current, state }) => [kind, current, state])).toEqual([
      ["here", true, null],
      ["ssh", false, "ended"],
    ]);
  });
});

describe("a removal that leaves an address on Tailscale", () => {
  const off = (port: number) => `tailscale serve --https=${port} --set-path=/ off`;
  const removed = (more: Record<string, unknown>) =>
    removedSsh("homelab", {
      state: "removed",
      lingering: "off",
      lingerOffCommand: null,
      ...more,
    } as MachineResult);

  it("#5139: says the address may stay and warns about a different program using it", () => {
    expect(removed({ tailscaleOffCommands: [off(443)] })).toEqual({
      line: "Clawtrate was removed from homelab, but your bots, their files and possibly its Tailscale address remain.",
      lingerOffCommand: null,
      tailscaleOff: {
        line: "Another program on homelab may now use this address. Check before removing it. ",
        commands: [off(443)],
      },
    });
    expect(removed({ tailscaleOffCommands: [off(8443), off(443)] }).tailscaleOff?.line).toBe(
      "Another program on homelab may now use this address. Check before removing it. ",
    );
  });

  it("#5139: names the address, not lingering, when both stay on", () => {
    const linger = "loginctl disable-linger sam";
    const both = removed({
      lingering: "on",
      lingerOffCommand: linger,
      tailscaleOffCommands: [off(443)],
    });
    expect(both.lingerOffCommand).toBe(linger);
    expect(both.tailscaleOff?.line).toMatch(/^Another program on homelab/);
    expect(both.tailscaleOff?.commands).toEqual([off(443)]);
  });

  it("#5139: says nothing of Tailscale when the removal named no command, or none of the package's", () => {
    const plain = {
      line: "Clawtrate was removed from homelab, but your bots and their files stay there.",
      lingerOffCommand: null,
    };
    for (const more of [
      {},
      { tailscaleOffCommands: [] },
      { tailscaleOffCommands: "x" },
      { tailscaleOffCommands: [1] },
    ])
      expect(removed(more), JSON.stringify(more)).toEqual(plain);
  });
});

describe("a failed removal", () => {
  const failed = (at: string) =>
    removeFailed({ state: "remove-failed", at } as MachineResult, "homelab");

  it("says it couldn't reach the machine, claiming nothing of what is there", () => {
    expect(failed("reach")).toBe("Couldn't reach homelab to remove Clawtrate.");
  });

  it("#4269: one whose answer was lost on the way says it couldn't be confirmed, never that it wasn't reached", () => {
    expect(failed("no-answer")).toBe("Couldn't confirm that homelab was removed.");
  });

  it("says it couldn't remove Clawtrate, still there and running, before its service is off", () => {
    for (const at of ["running", "service"])
      expect(failed(at)).toBe(
        "Couldn't remove Clawtrate from homelab. It's still installed there, and your bots keep running.",
      );
  });

  it("#4227: one that stopped after its service was off says that part is done, never that bots keep running", () => {
    for (const at of ["root", "home", "link", "program"])
      expect(failed(at)).toBe(
        "Clawtrate was stopped on homelab but couldn't be deleted. Bots there aren't running.",
      );
  });

  it("#4227: one whose answer never came says it couldn't be confirmed", () => {
    expect(removeFailed({ state: "unconfirmed" }, "homelab")).toBe(
      "Couldn't confirm that homelab was removed.",
    );
  });
});

describe("an SSH machine's phone", () => {
  /** Drawn with `connection`, the way the page draws it. */
  const drawn = (element: React.ReactElement, connection: ConnectionState = onBox()) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: {
          info: { kind: "desktop", version: "1.0.0" } as HostInfo,
          getState: () => ({ ...initialState, connection }),
          subscribe: () => () => {},
        } as unknown as ClawtrateBridge,
        children: element,
      }),
    ).replaceAll("&#x27;", "'");
  const row = (stop: ReturnType<typeof refusalOf> | null, asking = false) =>
    drawn(
      createElement(MachinePhoneRow, { name: "homelab", stop, asking, busy: asking, onPress() {} }),
    );
  const LINK = "clawtrate://pair?host=homelab.example.com&code=MADEUPCODEABCDEFGHIJ";
  const made = {
    kind: "made" as const,
    link: LINK,
    expiresAtMs: Date.UTC(2026, 11, 10, 14, 46),
    host: "homelab.example.com",
    codeId: "code-homelab",
  };
  const iPhone = { codeId: "code-homelab", deviceId: "device-iphone", name: "iPhone" };

  it("asks with Make a code, which reads Making a code… while one is made, and shows no link on the row", () => {
    const idle = row(null);
    expect(idle).toContain("Makes a setup code for homelab.<");
    expect(idle).toContain(">Make a code<");
    const asking = row(null, true);
    expect(asking).toContain(">Making a code…<");
    expect(asking).toContain('aria-disabled="true"');
    expect(asking).not.toContain("clawtrate://");
  });

  it.each<[Refused | "failed", string, string]>([
    [
      "no-phone",
      "Your other devices can't reach homelab yet. Check that Tailscale is on and signed in on homelab, then press Try again.",
      "Try again",
    ],
    ["not-installed", "Clawtrate isn't installed on homelab any more.", "Install again"],
    [
      "not-running",
      "Clawtrate isn't running on homelab. Press Try again to start it there.",
      "Try again",
    ],
    ["phone-code-failed", "Couldn't make a code. Press Try again.", "Try again"],
    ["failed", "Couldn't make a code. Press Try again.", "Try again"],
    [
      "key-gone",
      "homelab lost the key your devices check. To add a device, make a new key. Devices that check the old key must then be connected again.",
      "Make a new key",
    ],
    [
      "key-unreadable",
      "Clawtrate can't read the key your devices check on homelab. Restart homelab first. If that doesn't help, make a new key. Every device then has to be added again.",
      "Try again",
    ],
  ])(
    "%s: the row's grey line in its words, with its one button where it is",
    (state, line, button) => {
      const html = row(refusalOf(state, "homelab"));
      expect(html).toContain(
        `<small role="alert" data-testid="machine-phone-stop">${line}</small>`,
      );
      expect(html).not.toContain("Makes a setup code");
      expect(html).not.toContain("form-error");
      expect(
        html.match(
          /<button type="button" class="button" data-variant="primary"[^>]*>([^<]*)</,
        )?.[1],
      ).toBe(button);
    },
  );

  it("shows no Show what runs under the phone, nor on Remove", () => {
    expect(row(null)).not.toMatch(/show what runs/i);
    expect(row(refusalOf("no-phone", "homelab"))).not.toMatch(/show what runs/i);
    const remove = drawn(
      createElement(RemoveSheet, {
        machine: { kind: "ssh", name: "homelab", current: true, how: "ssh", state: "connected" },
        here: "this Mac",
        removal: null,
        onRemoved() {},
        onGone() {},
        onClose() {},
      }),
    );
    expect(remove).toContain("Remove Clawtrate from homelab?");
    expect(remove).not.toMatch(/show what runs/i);
  });

  it("opens the shared sheet on the code its engine made, leading to its Tailscale name", () => {
    expect(machineCode(made, "homelab")).toEqual({
      link: LINK,
      qr: LINK,
      leads: { kind: "tailscale", host: "homelab.example.com" },
      expiresAtMs: made.expiresAtMs,
    });
    const html = drawn(
      createElement(PhoneCodeSheet, {
        code: machineCode(made, "homelab"),
        machine: "homelab",
        joined: null,
        onNewCode() {},
        onRemove: async () => "removed" as const,
        onClose() {},
      }),
    );
    expect(html).toContain("Scan this with Clawtrate on your iPhone");
    expect(html).toContain("It leads to homelab.example.com, a Tailscale name. Expires at ");
  });

  it("turns to panel 2 only for a phone that joined with the code on screen", () => {
    const sheet = (connection: ConnectionState) =>
      drawn(
        createElement(PhoneCodeSheet, {
          code: machineCode(made, "homelab"),
          machine: "homelab",
          joined: joinedWith(connection.joined, made.codeId),
          onNewCode() {},
          onRemove: async () => "removed" as const,
          onClose() {},
        }),
        connection,
      );
    const joined = sheet(onBox({ joined: iPhone }));
    expect(joined).toContain("iPhone is connected");
    // The phone joins the machine's engine, so panel 2 names the machine.
    expect(joined).toContain("It can do everything in Clawtrate on homelab.");
    const other = sheet(onBox({ joined: { ...iPhone, codeId: "code-elsewhere" } }));
    expect(other).not.toContain("is connected");
    expect(other).toContain("Scan this with Clawtrate on your iPhone");
    // A code its engine gave no id for: no phone is ever said to have joined with it.
    expect(joinedWith(iPhone, undefined)).toBeNull();
  });
});

describe("this computer with no name", () => {
  it("#5951: is this Mac on a Mac, this PC on a PC, and this computer elsewhere", () => {
    const { computer: _named, ...unnamed } = base;
    const untold = { ...base, computer: "this computer" };
    for (const each of [unnamed, untold]) {
      expect(machinesOf(each, [], "win32")[0]!.name).toBe("this PC");
      expect(machinesOf(each, [], "darwin")[0]!.name).toBe("this Mac");
    }
    expect(machinesOf(unnamed, [], "darwin")[0]!.name).toBe("this Mac");
    expect(machinesOf(unnamed, [], "linux")[0]!.name).toBe("this computer");
    expect(machinesOf(unnamed, [])[0]!.name).toBe("this computer");
    expect(machinesOf(base, [], "linux")[0]!.name).toBe("this Mac");
  });
});

/** A home for a computer over SSH, as the host lists it. */
const sshHome = (id: string, name: string, connected = true): BotHome => ({
  id,
  name,
  kind: "ssh",
  current: false,
  connected,
  bots: [],
  tasksByBot: {},
});
it("#7437: a temporary computer says when it will disappear and offers to save again", () => {
  const home: BotHome = { ...sshHome("one", "Studio"), kind: "code" };
  const machine: Machine = {
    kind: "code",
    name: home.name,
    homeId: home.id,
    current: false,
    how: null,
    state: "connected",
  };
  const temporary = page(base, machine, [{ ...home, unsavedPairing: true }]);
  expect(temporary).toContain("until you quit");
  expect(temporary).toContain(">Save again<");
  expect(page(base, machine, [home])).not.toContain(">Save again<");
});

const hereHome: BotHome = { ...sshHome("here", "this Mac"), kind: "here", current: true };

describe("#3973: several computers over SSH", () => {
  it("#3973: another computer's page says how it is reached and its state, with Switch only while it is connected", () => {
    const list = [
      { id: "box", target: "box", name: "box", current: false, revoked: true, removal: null },
      { id: "mini", target: "mini", name: "mini", current: false, revoked: false, removal: null },
    ];
    const connection: ConnectionState = { ...base, machine: { kept: list[0]!, list, run: null } };
    const rows = machinesOf(connection, [], "darwin", [
      hereHome,
      sshHome("box", "box", false),
      sshHome("mini", "mini"),
    ]);
    expect(rows.map(({ name, state }) => [name, state])).toEqual([
      ["this Mac", "connected"],
      ["box", "ended"],
      ["mini", "connected"],
    ]);
    // Not in use: its page says its state. #4082: it can be removed, as the one in use can, and
    // connected again from there.
    const ended = page(connection, rows[1]);
    expect(ended).toContain(">Over SSH<");
    expect(ended).toContain(">Not connected<");
    expect(ended).toContain(">Connect again<");
    for (const button of [">Retry<", ">Switch<"]) expect(ended).not.toContain(button);
    expect(ended).toContain(">Remove Clawtrate from box…<");
    const connected = page(connection, rows[2]);
    expect(connected).toContain(">Connected<");
    expect(connected).toContain(">Switch<");
    expect(connected).toContain(">Remove Clawtrate from mini…<");
  });

  it("#6053 #7501: Settings says a locked SSH key only on the affected computer, in use or offline, with its commands behind Other ways", () => {
    const wait = {
      since: 1,
      failed: 1,
      gaveUp: { why: "sign-in-failed", passphrase: true },
    } as const;
    const otherComputer = { name: "homelab", host: "box", current: true, here: "this PC" };
    const current = page(onBox({ status: "reconnecting", otherComputer, wait }));
    const locked = { ...sshHome("box", "homelab", false), passphrase: true as const };
    const homes = [hereHome, locked, sshHome("mini", "mini", false)];
    const rows = machinesOf(base, [], "win32", homes);
    const away = rows.find((each) => each.homeId === "box")!;
    expect(stateOf(away, null)?.word).toBe("Passphrase needed");
    for (const html of [current, page({ ...base, computer: "this PC" }, away, homes)]) {
      const at = html.indexOf("<details");
      const end = html.indexOf("</details>", at);
      const ways = html.slice(at, end).replace(/<[^>]+>/g, "");
      const main = html.slice(0, at) + html.slice(end);
      const text = main.replace(/<[^>]+>/g, "");
      expect(text).toContain("Your SSH key for homelab is locked");
      expect(text).toContain("It needs its passphrase. Connect with a code instead");
      expect(text).toMatch(/Connect with a code\s*Check again/);
      expect(main).not.toMatch(/PowerShell|Terminal|ssh-add|Copy command/);
      expect(ways).toContain("Then run ssh-add in a normal PowerShell window");
      expect(ways).toContain("Start-Service ssh-agent");
    }
    const other = page(
      base,
      rows.find((each) => each.homeId === "mini"),
      homes,
    );
    expect(other).toContain(">Retry<");
    expect(other).not.toMatch(/passphrase|PowerShell/);
    const unknown = page(
      onBox({
        status: "reconnecting",
        otherComputer,
        wait: { ...wait, gaveUp: { why: "sign-in-failed" } },
      }),
    );
    const [main, ways] = unknown.split("<details");
    expect(main).toContain("homelab refused the sign-in.");
    expect(main).toContain("Connect with a code");
    expect(main).not.toContain("Terminal");
    expect(ways?.replace(/<[^>]+>/g, "")).toContain("ssh box");
    expect(unknown).not.toMatch(/passphrase|PowerShell/);
  });

  it("#4082: another computer's page over SSH says its own connecting, its own check with Verify, and Retry while it is offline", () => {
    const entry = (id: string, revoked: boolean) => ({
      id,
      target: id,
      name: id,
      current: false,
      revoked,
      removal: null,
    });
    const homes = [hereHome, sshHome("box", "box", false), sshHome("mini", "mini", false)];
    const at = (connection: ConnectionState, name: string) =>
      page(
        connection,
        machinesOf(connection, [], "darwin", homes).find((each) => each.name === name),
      );
    const run = { name: "box", step: "connect", status: "running" as const, results: {} };
    const list = [entry("box", true), entry("mini", false)];
    const connecting: ConnectionState = { ...base, machine: { kept: list[0]!, list, run } };
    // box connects again: said on its page alone, with nothing to press meanwhile.
    const box = at(connecting, "box");
    expect(box).toContain(">Connecting…<");
    expect(box).not.toContain(">Connect again<");
    expect(at(connecting, "mini")).not.toContain(">Connecting…<");
    // mini, offline: Retry on its own page.
    const mini = at(connecting, "mini");
    expect(mini).toContain(">Offline<");
    expect(mini).toContain(">Retry<");
    // Pressed, it connects until that try ends.
    const pressed = [list[0]!, { ...list[1]!, trying: true as const }];
    const trying = at({ ...base, machine: { kept: list[0]!, list: pressed, run } }, "mini");
    expect(trying).toContain(">Connecting…<");
    expect(trying).not.toContain(">Retry<");
    // box's own check, on its entry: said with Verify on box's page, never on mini's.
    const check = { state: "waiting" as const, name: "box", key: 1, id: "box" };
    const checked: ConnectionState = {
      ...base,
      machine: { kept: list[0]!, list: [{ ...list[0]!, check }, list[1]!], run, check },
    };
    expect(at(checked, "box")).toContain("Tailscale needs you to verify access to box.");
    expect(at(checked, "box")).toContain(">Verify<");
    expect(at(checked, "mini")).not.toContain("verify access");
    expect(at(checked, "mini")).not.toContain(">Verify<");
    // Removed there, and only the list's write left: Remove finishes it, never Connect again.
    const left = [{ ...list[0]!, removal: { state: "save-failed" } }, list[1]!];
    const removed: ConnectionState = {
      ...base,
      machine: { kept: left[0]!, list: left, run: null },
    };
    expect(at(removed, "box")).toContain(">Not connected<");
    expect(at(removed, "box")).not.toContain(">Connect again<");
  });

  it("#6441: a computer that restarts on its update says so on its row and its page, in use or not, with no Retry until that wait is over", () => {
    const box = (current: boolean, engineUpdate: EngineUpdateState) => {
      const entry = {
        id: "box",
        target: "box",
        name: "box",
        current,
        revoked: false,
        removal: null,
      };
      const connection: ConnectionState = {
        ...base,
        ...(current && {
          status: "reconnecting" as const,
          otherComputer: { name: "box", host: "box", current: true, here: "this Mac" },
        }),
        machine: { kept: entry, list: [entry], run: null },
      };
      const machine = machinesOf(connection, [], "darwin", [
        { ...hereHome, current: !current },
        { ...sshHome("box", "box", false), current, engineUpdate },
      ]).find((each) => each.name === "box")!;
      return { machine, page: page(connection, machine) };
    };
    const restarting = { phase: "restarting" } as const;
    const failed = { phase: "failed", reason: "not-running", asked: true } as const;
    const away = box(false, restarting);
    expect(stateOf(away.machine, null)).toEqual({ word: "Restarting…" });
    expect(away.page).toContain(">Restarting…<");
    expect(away.page).not.toContain(">Retry<");
    const inUse = box(true, restarting);
    expect(stateOf(inUse.machine, "Reconnecting…")).toEqual({ word: "Restarting…" });
    expect(inUse.page).not.toMatch(/Reconnecting|Offline|>Retry</);
    // The host stopped trying, or the restart took too long.
    expect(stateOf(inUse.machine, "Not connected")?.word).toBe("Not connected");
    const over = box(false, failed);
    expect(stateOf(over.machine, null)).toEqual({ word: "Offline" });
    expect(over.page).toContain(">Retry<");
    expect(stateOf(box(true, failed).machine, null)).toEqual({ word: "Reconnecting…" });
  });

  it("#4082: a computer over SSH whose session its engine ended says why on its page, and one offline or left by a failed removal doesn't", () => {
    const box = (
      revoked: boolean,
      removal: { state: string } | null = null,
      more: Partial<KeptMachineEntry> = {},
    ) => {
      const kept = { id: "box", target: "box", name: "box", current: false, revoked, removal };
      const entry: KeptMachineEntry = { ...kept, ...more };
      const connection: ConnectionState = {
        ...base,
        machine: { kept: entry, list: [entry], run: null },
      };
      const rows = machinesOf(connection, [], "darwin", [hereHome, sshHome("box", "box", false)]);
      return page(connection, rows[1]);
    };
    const why = "It was removed there, or went unused for 30 days.";
    const ended = box(true);
    expect(ended).toContain(`${why}<`);
    expect(ended).not.toContain("setup code");
    expect(box(false)).not.toContain(why);
    for (const state of ["remove-failed", "save-failed"])
      expect(box(true, { state })).not.toContain(why);
    // #4227: nor one an earlier launch may have removed it from.
    expect(box(true, null, { unfinished: true })).not.toContain(why);
  });

  it("#4082: a computer by setup code whose session ended reads Not connected and offers Paste a setup code, and one only offline doesn't", () => {
    const code = (id: string, ended: boolean): BotHome => ({
      ...sshHome(id, id, false),
      kind: "code",
      ...(ended && { ended: true as const }),
    });
    const rows = machinesOf(base, [], "darwin", [
      hereHome,
      code("studio", true),
      code("office", false),
    ]);
    expect(rows.map(({ name, state }) => [name, state])).toEqual([
      [hereHome.name, "connected"],
      ["studio", "ended"],
      ["office", "offline"],
    ]);
    const studio = page(base, rows[1]);
    expect(studio).toContain(">Not connected<");
    expect(studio).toContain(">Paste a setup code<");
    // Why, for the one its engine ended only.
    const why = "It was removed there, or went unused for 30 days.";
    expect(studio).toContain(why);
    expect(studio).toContain(">Remove studio from this Mac…<");
    for (const button of [">Connect again<", ">Retry<", ">Switch<"])
      expect(studio).not.toContain(button);
    const office = page(base, rows[2]);
    expect(office).not.toContain(">Paste a setup code<");
    expect(office).not.toContain(why);
  });

  it.each([
    ["code", "other"],
    ["code", "none"],
    ["ssh", "other"],
    ["ssh", "none"],
  ] as const)(
    "#4551: a computer added by %s that showed %s in place of its key says so in the list and on its page, in use or not, with what to do",
    (kind, found) => {
      const way =
        kind === "code"
          ? "get a new setup code. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code"
          : "press Connect again";
      const then =
        kind === "code"
          ? ". If that doesn't help, make a new key there, in Settings › Computers. Then paste a new setup code here."
          : ", then press Connect again. If that doesn't help, make a new key.";
      const [word, title, line] =
        found === "other"
          ? [
              "Key changed",
              "studio shows a new key",
              `Clawtrate checks a computer's key before it signs in, and this isn't the one it knows. If a new key was made on studio, ${way}. ${kind === "code" ? "If no new key was made" : "If not"}, another computer may be answering at its address, so don't connect.`,
            ]
          : [
              "No key",
              "studio has no key to show",
              `Clawtrate checks a computer's key before it signs in. Update and restart Clawtrate on studio first${then}`,
            ];
      const wait = { since: 1, failed: 1, gaveUp: { why: "key", found } } as const;
      const entry = {
        id: "studio",
        target: "studio",
        name: "studio",
        revoked: false,
        removal: null,
      };
      for (const current of [false, true]) {
        const kept = { ...entry, current };
        const connection: ConnectionState = {
          ...(current ? onCode({ status: "disconnected", wait }) : base),
          ...(kind === "ssh" && { machine: { kept, list: [kept], run: null } }),
        };
        const home = {
          ...sshHome("studio", "studio", false),
          ...{ kind, current, keyFound: found },
        };
        const row = machinesOf(connection, [], "darwin", [hereHome, home]).find(
          (each) => each.name === "studio",
        )!;
        expect(stateOf(row, null)).toEqual({ word });
        const html = page(connection, row);
        expect(html).toContain(`${title}<`);
        expect(html).toContain(`${line}<`);
        if (kind === "ssh" && found === "other") {
          const retry = { ...kept, failed: { state: "ssh-failed" } };
          const warning = page({ ...connection, machine: { kept, list: [retry], run: null } }, row);
          expect(warning).toContain(line);
          expect(warning).not.toMatch(/Connect with a code|Check name and user/);
        }
        expect(html).toContain(kind === "code" ? ">Paste a setup code<" : ">Connect again<");
        const command = "clawtrate-engine pair --new-key";
        // Over SSH its key is made from here; else the command stands behind Other ways alone.
        const none = found === "none";
        const [open, closed] = html.split("<details");
        expect(open!.replace(/<[^>]*>/g, "")).not.toContain(command);
        expect(closed?.replace(/<[^>]*>/g, "").includes(command) ?? false).toBe(
          none && kind === "code",
        );
        expect(html.includes(">Make a new key<")).toBe(none && kind === "ssh");
        for (const button of [">Retry<", ">Try now<", ">Try again<", ">Switch<"])
          expect(html).not.toContain(button);
      }
    },
  );

  it("#4082: a code for another computer says which, whether it was added, connected already or connected again, and that this one still isn't", () => {
    const said = (was: "new" | "connected" | "away") =>
      anotherLine({ kind: "another", name: "office", was }, "studio");
    expect(said("new")).toBe(
      "That code was for office, so office was added. studio still isn't connected.",
    );
    expect(said("connected")).toBe(
      "That code was for office, which is already connected. studio still isn't.",
    );
    expect(said("away")).toBe(
      "That code was for office, so office is connected again. studio still isn't.",
    );
  });

  it("#4269: a code for another computer of the same name says so, whatever short code this one has", () => {
    const said = (was: "new" | "connected" | "away", name: string) =>
      anotherLine({ kind: "another", name: "studio", was }, name, "studio");
    for (const name of ["studio", "studio · 3F9A"]) {
      expect(said("new", name)).toBe(
        "That code was for another Clawtrate, also called studio. It was added to the list. This one still isn't connected.",
      );
      expect(said("connected", name)).toBe(
        "That code was for another Clawtrate, also called studio, which is already connected. This one still isn't.",
      );
      expect(said("away", name)).toBe(
        "That code was for another Clawtrate, also called studio. It's connected again. This one still isn't.",
      );
    }
    // This Mac's background engine, on the page of another computer that is called as it is listed
    // or as a sentence has it; and on any other page.
    const mine = { kind: "another", name: "this Mac", listed: "This Mac", was: "new" } as const;
    for (const name of ["This Mac", "this Mac"])
      expect(anotherLine(mine, name)).toBe(
        `That code was for another Clawtrate, also called ${name}. It was added to the list. This one still isn't connected.`,
      );
    expect(anotherLine(mine, "studio")).toBe(
      "That code was for this Mac, so this Mac was added. studio still isn't connected.",
    );
  });

  it("#4269: a code for another computer that isn't connected yet never says it is", () => {
    const said = (was: "new" | "connected" | "away", other = "office") =>
      anotherLine({ kind: "another", name: other, was, connecting: true }, "studio");
    expect(said("new")).toBe(
      "That code was for office, so office was added. studio still isn't connected.",
    );
    // Nor anything else of that one that would stop being so: its own row says how it is.
    for (const was of ["connected", "away"] as const) {
      expect(said(was)).toBe("That code was used for office. studio still isn't connected.");
      expect(said(was, "studio")).toBe(
        "That code was used for another Clawtrate, also called studio. This one still isn't connected.",
      );
    }
  });

  it("#4269: a computer whose new connection is still being tried reads Connecting…, and Offline once it isn't", () => {
    const drawn = (connecting: boolean) => {
      const home: BotHome = {
        ...sshHome("studio", "studio", false),
        kind: "code",
        ...(connecting && { connecting: true as const }),
      };
      const homes = [hereHome, home];
      return page(
        base,
        machinesOf(base, [], "darwin", homes).find((each) => each.kind === "code"),
        homes,
      );
    };
    expect(drawn(true)).toContain("Connecting…");
    expect(drawn(true)).not.toContain("Offline");
    expect(drawn(false)).toContain("Offline");
    expect(drawn(false)).not.toContain("Connecting…");
  });

  it("#4269: a computer where another Clawtrate answers now says that, in use or not, in place of a removal there", () => {
    const why = "It was removed there, or went unused for 30 days.";
    const cases = [
      {
        kind: "code" as const,
        inUse: onCode(ENDED),
        line: "Another Clawtrate answers at its address now. If you installed it again there, paste a new setup code.",
        press: ">Paste a setup code<",
      },
      {
        kind: "ssh" as const,
        inUse: onBox(ENDED),
        line: "Another Clawtrate answers there now.",
        press: ">Connect again<",
      },
    ];
    for (const { kind, inUse, line, press } of cases)
      for (const current of [false, true]) {
        const home: BotHome = { ...sshHome("other", "other", false), kind, current, ended: true };
        const connection = current ? inUse : base;
        const drawn = (homes: BotHome[]) =>
          page(
            connection,
            machinesOf(connection, [], "darwin", homes).find((each) => each.kind === kind),
            homes,
          );
        const here = { ...hereHome, current: !current };
        const replaced = drawn([here, { ...home, replaced: true }]);
        expect(replaced).toContain(line);
        expect(replaced).not.toContain(why);
        expect(replaced).toContain(press);
        const refused = drawn([here, home]);
        expect(refused).toContain(why);
        expect(refused).not.toContain("Another Clawtrate answers");
      }
  });

  it("#3973: a connected computer over SSH with no way said reads plain Connected", () => {
    const shown: Machine = {
      kind: "ssh",
      homeId: "box",
      name: "box",
      current: false,
      how: null,
      state: "connected",
    };
    expect(page(base, shown)).toContain(">Connected<");
    expect(page(base, shown)).not.toContain("undefined");
  });

  /** What the window gets with `count` computers kept over SSH, the second's session ended there. */
  const manyOver = (count: number) => {
    const names = Array.from({ length: count }, (_, i) => `box-${String(i + 1).padStart(3, "0")}`);
    const list = names.map((name, i) => ({
      id: name,
      target: name,
      name,
      current: false,
      revoked: i === 1,
      removal: null,
    }));
    const homes = names.map((name, i) => ({
      ...sshHome(name, name, i !== 1),
      ownName: name,
      ...(i === 1 && { ended: true as const }),
    }));
    const state = enforceState({
      ...initialState,
      connection: { ...base, machine: { kept: list[0]!, list, run: null } },
      botHomes: [hereHome, ...homes],
    });
    const first = { name: names[0]!, names: [names[0]!], from: ["tailscale" as const] };
    const found: FoundMachine[] = [{ ...first, windows: false, online: true }];
    const rows = machinesOf(state.connection, found, "darwin", state.botHomes);
    return { names, state, ssh: rows.filter((row) => row.kind === "ssh") };
  };
  const saysAll = ({ names, ssh }: ReturnType<typeof manyOver>) => {
    expect(ssh.map((row) => row.name)).toEqual(names);
    expect(ssh.map((row) => row.how)).toEqual(names.map((_, i) => (i === 0 ? "tailscale" : "ssh")));
    expect(ssh.map((row) => row.state)).toEqual(
      names.map((_, i) => (i === 1 ? "ended" : "connected")),
    );
    expect(stateOf(ssh[1]!, null)?.word).toBe("Not connected");
  };

  it("#3991: with 66 computers over SSH each says how it is reached, an ended session says Not connected, and none loses its details", () => {
    const many = manyOver(66);
    saysAll(many);
    expect(many.state.connection.machine?.list?.map((each) => each.id)).toEqual(many.names);
  });

  it("#3991: past the most the window's list holds, each still says how it is reached and that its session ended", () => {
    const many = manyOver(MAX_KEPT_MACHINES + 2);
    saysAll(many);
    // Their bots don't stop with this app, as this computer's do.
    expect(hereOffOf(many.ssh[0]!, many.state.connection)).toBe(
      "Bots here work while box-001 is awake",
    );
  });
});

describe("#4082: removing any computer", () => {
  /** The Remove sheet for `homelab`, not in use, opened on the host's last `removal`. */
  const sheet = (
    removal: MachineResult | null,
    names: Partial<Machine> = {},
    state: Partial<ClawtrateState> = {},
    here = "this Mac",
  ) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: {
          info: { kind: "desktop", version: "1.0.0" } as HostInfo,
          getState: () => ({ ...initialState, connection: base, ...state }),
          subscribe: () => () => {},
          send: () => new Promise(() => {}),
          invoke: () => new Promise(() => {}),
        } as unknown as ClawtrateBridge,
        children: createElement(RemoveSheet, {
          machine: {
            kind: "ssh",
            name: "homelab",
            current: false,
            how: "ssh",
            state: "ended",
            ...names,
          },
          here,
          removal,
          onRemoved() {},
          onGone() {},
          onClose() {},
        }),
      }),
    ).replaceAll("&#x27;", "'");

  it("#9586: before Clawtrate is removed from a computer, the question says who can't reach its bots any more and what stays there", () => {
    expect(sheet(null)).toContain(
      "They can't be reached from this Mac, a phone or another computer any more. Your bots, their files and any accounts you connected stay on homelab.",
    );
  });

  it("#3873: the page says Clawtrate may still be on it once a Remove got no answer, also after one that couldn't reach it", () => {
    const about = (removal: object) =>
      /Clawtrate (?:stays|may still be) on homelab\. Add it again to remove it from there\./u.exec(
        sheet(removal as MachineResult),
      )?.[0];
    const stays = "Clawtrate stays on homelab. Add it again to remove it from there.";
    const mayBe = "Clawtrate may still be on homelab. Add it again to remove it from there.";
    expect(about({ state: "remove-failed", at: "no-answer" })).toBe(mayBe);
    expect(about({ state: "remove-failed", at: "reach", unsure: true })).toBe(mayBe);
    expect(about({ state: "remove-failed", at: "reach" })).toBe(stays);
    expect(about({ state: "remove-failed", at: "program" })).toBe(stays);
  });

  it("#4124: removing this Mac from this app says beforehand what lets it back in, where a device waits", () => {
    const back =
      "To come back, it needs a yes on another device, or the administrator's command on this Mac.";
    const joining = { letIn: false, requests: [] };
    const here = { kind: "here", name: "this Mac", state: "connected" } as const;
    expect(sheet(null, { ...here, current: true }, { joining })).toContain(back);
    expect(sheet(null, { ...here, current: true })).not.toContain(back);
    // Another computer's bots are shown: what is known is that one's.
    expect(sheet(null, { thisMac: true, kind: "code" }, { joining })).not.toContain(back);
    expect(sheet(null, { current: true }, { joining })).not.toContain(back);
  });

  it("#7086: with a message typed there and not sent, Remove says it goes too, for each kind of computer, and never otherwise", () => {
    const goes = (from: string) =>
      `Unsent words or files in 1 chat will be deleted from ${from}. To keep any, go back and copy them first.`;
    const homes = ["e-studio", "e-other"].map((gatewayId) => ({ id: gatewayId, gatewayId }));
    const state = { botHomes: homes as unknown as NonNullable<ClawtrateState["botHomes"]> };
    const kinds: Partial<Machine>[] = [
      { kind: "ssh" },
      { kind: "code" },
      { kind: "code", thisMac: true },
    ];
    const says = (home: string) =>
      kinds.map((each) =>
        sheet(null, { ...each, homeId: home }, state).includes(
          goes(each.thisMac ? "this app" : "this Mac"),
        ),
      );
    expect(says("e-studio")).toEqual([false, false, false]);
    writeDraft("engine:e-studio|t1", "Water the beds");
    try {
      expect(says("e-studio")).toEqual([true, true, true]);
      expect(says("e-other")).toEqual([false, false, false]);
      // After one that failed, Only remove it from here takes them along as well.
      const failed = sheet(
        { state: "remove-failed", at: "reach" } as MachineResult,
        { homeId: "e-studio" },
        state,
      );
      expect(failed).toContain("Only remove it from this Mac");
      expect(failed).toContain(goes("this Mac"));
      // The same engine added twice: its other entry keeps them.
      const twice = [...homes, { id: "again", gatewayId: "e-studio" }] as unknown as BotHome[];
      expect(sheet(null, { homeId: "e-studio" }, { botHomes: twice })).not.toContain(
        goes("this Mac"),
      );
    } finally {
      writeDraft("engine:e-studio|t1", "");
    }
  });

  it("#5163: this Mac is small in the question, and has its capital where it begins a sentence", () => {
    const app = { state: "open", app: "on" } as const;
    const own = { kind: "here", name: "this Mac", state: "connected", current: true } as const;
    const beside = { kind: "code", name: "This Mac", ownName: "This Mac", thisMac: true } as const;
    expect(page({ ...base, backgroundEngine: app })).toContain("Remove this Mac from this app…");
    expect(page(base, { ...own, how: "code", ...beside })).toContain(
      "Remove this Mac from this app…",
    );
    for (const each of [own, beside]) {
      expect(sheet(null, each)).toContain("Remove this Mac from this app?");
      const failed = sheet({ state: "save-failed" }, each);
      expect(failed).toContain("This Mac is still on it.");
    }
    // A name the person gave it stays as it is.
    const named = sheet(null, { ...beside, name: "This old Mac", called: "This old Mac" });
    expect(named).toContain("Remove This old Mac from this app?");
    const old = sheet(
      { state: "save-failed" },
      { ...own, name: "this old Mac" },
      {},
      "this old Mac",
    );
    expect(old).toContain("Remove this old Mac from this app?");
    expect(old).toContain("this old Mac is still on it.");
  });

  it("#7443: a lost answer offers Try again without promising the program is there", () => {
    const drawn = sheet({ state: "remove-failed", at: "no-answer" } as MachineResult);
    expect(drawn).toContain("Couldn't confirm that homelab was removed.");
    expect(drawn).toContain(">Try again<");
    expect(drawn).not.toContain("Clawtrate stays on homelab");
  });

  it("#7862: only an unsettled record before removal offers a restart and local removal", () => {
    const hint = "If it's the right computer, restart it and sign in there, then try again.";
    const before = sheet({ state: "installation-unverified", at: "unsettled" } as MachineResult);
    expect(before).toContain(hint);
    expect(before).toContain("Only remove it from this Mac");
    expect(sheet({ state: "installation-unverified" })).not.toContain(hint);
    const after = sheet({ state: "remove-failed", at: "program" } as MachineResult);
    expect(after).toContain("Clawtrate was stopped on homelab");
    expect(after).not.toContain(hint);
  });

  it("#7436: an installation that could not be matched offers only local removal", () => {
    const drawn = sheet({ state: "installation-unverified" });
    expect(drawn).toContain("the same installation");
    expect(drawn).toContain("Only remove it from this Mac");
    expect(drawn).not.toContain(">Try again<");
  });

  it("#4082: a removal whose write here failed says the computer is still listed, with Try again only", () => {
    const failed = { state: "save-failed" } as MachineResult;
    expect(removeFailed(failed, "homelab")).toBe(
      "Couldn't update the list of computers. homelab is still on it.",
    );
    const drawn = sheet(failed);
    expect(drawn).toContain("Couldn't update the list of computers. homelab is still on it.");
    expect(drawn).toContain(">Try again<");
    expect(drawn).not.toContain("Only remove it from");
    // One Clawtrate couldn't be removed from still offers it.
    expect(sheet({ state: "remove-failed", at: "service" } as MachineResult)).toContain(
      "Only remove it from this Mac",
    );
  });

  it("#4178: the question, and its failure, show the person's name for the computer with its short code, and its own name", () => {
    const own = "Its own name is homelab.";
    const names = { name: "Den · 3F9A", ownName: "homelab", called: "Den" };
    const asked = sheet(null, names);
    expect(asked).toContain("Den · 3F9A");
    expect(asked).toContain(own);
    // Read out with the question.
    const read = (drawn: string) => /aria-describedby="([^"]*)"/.exec(drawn)?.[1];
    expect(read(asked)).toBe("machine-remove-own machine-remove-line machine-remove-run");
    expect(asked).toContain('id="machine-remove-run"');
    const failed = sheet({ state: "save-failed" }, names);
    // With no line about runs, none is named (#6469).
    expect(read(failed)).toBe("machine-remove-own machine-remove-line");
    expect(failed).not.toContain('id="machine-remove-run"');
    expect(failed).toContain("Den · 3F9A is still on it.");
    expect(failed).toContain(own);
    // Under its own name there is nothing more to say.
    expect(sheet(null, { ownName: "homelab" })).not.toContain("Its own name is");
  });
});

describe("#4178: a name of the person's own for another computer", () => {
  /** This Mac in use, with homelab over SSH beside it, as the host lists it under `names`. */
  const listed = (names: Partial<BotHome>, entry: object = {}) => {
    const home = (id: string, name: string, kind: "here" | "ssh"): BotHome => ({
      id,
      name,
      kind,
      current: kind === "here",
      connected: true,
      gatewayId: id,
      bots: [],
      tasksByBot: {},
    });
    const name = names.name ?? "homelab";
    const state = { name, current: false, revoked: false, removal: null, ...entry };
    const connection: ConnectionState = {
      ...base,
      machine: {
        kept: state,
        list: [{ ...state, id: "home-homelab", target: "homelab" }],
        run: null,
      },
    };
    const homes = [
      home("home-here", "this Mac", "here"),
      { ...home("home-homelab", "homelab", "ssh"), ownName: "homelab", ...names },
    ];
    return { connection, machines: machinesOf(connection, [], undefined, homes) };
  };
  const ssh = (machines: Machine[]) => machines.find((each) => each.kind === "ssh")!;

  it("#4178: the Name row shows its own name, and the person's with its own name under it", () => {
    const own = listed({});
    const before = page(own.connection, ssh(own.machines));
    expect(before).toContain(">Name</span><small>homelab</small>");
    expect(before).toContain('aria-label="Rename homelab"');
    expect(before).not.toContain("Its own name is");
    const den = listed({ name: "Den · 3F9A", called: "Den" });
    const after = page(den.connection, ssh(den.machines));
    expect(after.replaceAll(/ id="[^"]*"/g, "")).toContain(
      ">Name</span><small>Den</small><small>Its own name is homelab.</small>",
    );
    expect(after).toContain('aria-label="Rename Den · 3F9A"');
  });

  it("#4178: one listed past what the window is told of is still set up again by its SSH name", () => {
    const { connection } = listed({});
    const { list: _, ...machine } = connection.machine!;
    const home: BotHome = {
      id: "home-homelab",
      name: "Den",
      ownName: "homelab",
      called: "Den",
      kind: "ssh",
      current: false,
      connected: false,
      gatewayId: null,
      bots: [],
      tasksByBot: {},
    };
    const machines = machinesOf({ ...connection, machine: { ...machine, kept: null } }, [], "", [
      home,
    ]);
    expect(ssh(machines)).toMatchObject({ name: "Den", target: "homelab" });
  });

  it("#4178: this Mac has no Name row", () => {
    const { connection, machines } = listed({});
    const here = machines.find((each) => each.kind === "here")!;
    expect(page(connection, here)).not.toContain('data-testid="computer-name"');
  });

  it("#4178: why Connect again failed names it by the person's name, and its command by the SSH name", () => {
    const { connection, machines } = listed(
      { name: "Den", called: "Den", connected: false, ended: true },
      { revoked: true, failed: { state: "sign-in-failed" } },
    );
    const html = page(connection, ssh(machines));
    expect(html).toContain("Den");
    expect(html).toContain("Den refused the sign-in.");
    expect(html.split("<details")[0]).not.toContain("Terminal");
    expect(html.replace(/<[^>]+>/g, "")).toContain("ssh homelab");
    expect(html).not.toContain("ssh Den");
  });

  it.each<[string, object, string]>([
    [
      "own choice, for one whose key couldn't be read",
      { state: "host-unknown", why: "unread" },
      "Clawtrate couldn't check Den.",
    ],
    [
      "own choice, for one not reached",
      { state: "unreachable" },
      "Check that Den is on and online.",
    ],
  ])("#4178: why Connect again failed says the name of the person's %s", (_, failed, line) => {
    const { connection, machines } = listed(
      { name: "Den", called: "Den", connected: false, ended: true },
      { revoked: true, failed },
    );
    expect(page(connection, ssh(machines))).toContain(line);
  });
});

describe("#4227: why Connect again failed, on that computer's page", () => {
  /** homelab over SSH, its session there ended, with `change` in its entry; in use or not. */
  const ended = (current: boolean, change: object): ConnectionState => {
    const state = { name: "homelab", current, revoked: true, removal: null };
    return {
      ...(current ? onBox(ENDED) : base),
      machine: {
        kept: state,
        list: [{ ...state, id: "home-homelab", target: "homelab", ...change }],
        run: null,
      },
    };
  };
  const drawn = (current: boolean, change: object) => {
    const connection = ended(current, change);
    return page(
      connection,
      machinesOf(connection, []).find((each) => each.kind === "ssh")!,
    );
  };

  it.each<[string, string, string | null, string]>([
    [
      "unreachable",
      "Can't reach homelab.",
      "Check that homelab is on and online. Then",
      "Try again",
    ],
    ["not-installed", "Clawtrate isn't installed on homelab any more.", null, "Install again"],
    [
      "not-running",
      "Clawtrate isn't running on homelab.",
      "Press Try again to start it",
      "Try again",
    ],
    [
      "no-session",
      "Clawtrate isn't running on homelab.",
      "It starts when you sign in",
      "Try again",
    ],
    [
      "other-version",
      "homelab runs another version.",
      "Update Clawtrate on both computers, then",
      "Try again",
    ],
    [
      "check-ended",
      "Tailscale's check for homelab ended.",
      "Try again to get a new one.",
      "Try again",
    ],
    ["connect-failed", "Couldn't connect this Mac to homelab.", "Press Try again.", "Try again"],
  ])("#4227: %s, in use or not", (state, title, line, button) => {
    for (const current of [false, true]) {
      const html = drawn(current, { failed: { state } });
      expect(html).toContain(`>${title}</small>`);
      if (line !== null) expect(html).toContain(`<small>${line}`);
      expect(html).toContain(`>${button}</button>`);
      expect(html).not.toContain(">Connect again<");
      expect(html).not.toContain("went unused for 30 days");
    }
  });

  it("#4269: another version there says to update both computers, as the newer one may be either", () => {
    for (const current of [false, true])
      expect(drawn(current, { failed: { state: "other-version" } })).toContain(
        "Update Clawtrate on both computers, then press Try again.",
      );
  });

  it("#4227: one a removal was started on before a relaunch offers Remove, and no Connect again", () => {
    // Its session there may have ended first, or not.
    for (const revoked of [true, false]) {
      const html = drawn(false, { revoked, unfinished: true });
      expect(html).toContain(">Not connected<");
      expect(html).toContain(">Remove Clawtrate from homelab…<");
      expect(html).not.toMatch(/>(Connect again|Retry|Try again|Switch)</);
    }
  });
});

it("#4509: a computer's own name under the person's is the one the host shows, and ssh keeps the full one", () => {
  const own = { ownName: "box.local", ownShown: "box" };
  const rowOf = (called: string) =>
    machinesOf(base, [], "darwin", [hereHome, { ...sshHome("box", called), ...own, called }])[1];
  expect(rowOf("Desk")).toMatchObject({ called: "Desk", ownName: "box", target: "box.local" });
  // Named by the person as it reads now: one name, said once.
  const row = rowOf("box");
  expect(row).toMatchObject({ name: "box", ownName: "box" });
  expect(row).not.toHaveProperty("called");
});

describe("#4124: both sides of this Mac", () => {
  const OWN = "This Mac, while Clawtrate is open";
  /** The app's own engine with this Mac's background engine beside it, as the host lists them. */
  const both = (background = false): BotHome[] => [
    { ...hereHome, name: OWN, current: !background },
    {
      ...sshHome("background", "This Mac"),
      ownName: "This Mac",
      kind: "code",
      thisMac: true,
      current: background,
    },
  ];
  const listed = (homes: BotHome[]) => machinesOf(base, [], "darwin", homes);

  it("#4124: beside the background engine a sentence says this Mac, never the row's long name", () => {
    expect(hereIn(base, "darwin", both())).toBe("this Mac");
    expect(hereIn(base, "darwin", both(true))).toBe("this Mac");
    // Alone, this computer is its bot home's name, as before.
    expect(hereIn(base, "darwin", [{ ...hereHome, name: "this Mac" }])).toBe("this Mac");
    expect(hereIn(base, "darwin")).toBe("this Mac");
  });

  it("#4124: beside the background engine the app's own page says its bots work while Clawtrate is open and this Mac is awake, as it does alone", () => {
    const homes = both();
    const own = listed(homes).find(({ kind }) => kind === "here")!;
    const html = page(base, own, homes);
    expect(html).toContain(">Bots here work while Clawtrate is open and this Mac is awake.<");
    expect(html).not.toContain("Bots work while");
    expect(page(base)).toContain("Bots work while Clawtrate is open and this Mac is awake.");
    // Its row, while the bots shown are the background engine's, says the same.
    const away = listed(both(true)).find(({ kind }) => kind === "here")!;
    expect(hereOffOf(away, base)).toBe(
      "Bots here work while Clawtrate is open and this Mac is awake",
    );
    expect(hereOffOf({ ...machine(base), current: false }, base)).toBe(
      "Bots here work while Clawtrate is open and this Mac is awake",
    );
  });

  it("#5255: bots in the background work while this Mac is awake, with Clawtrate open or not", () => {
    const background: ConnectionState = {
      ...base,
      backgroundEngine: { state: "open", app: "on" },
    };
    expect(page(background)).toContain(">Bots work while this Mac is awake.<");
    expect(hereOffOf({ ...machine(background), current: false }, background)).toBe(
      "Bots here work while this Mac is awake",
    );
  });

  it("#4124: beside the app's own, the background side's page says its bots keep working after you quit Clawtrate", () => {
    for (const background of [false, true]) {
      const homes = both(background);
      const shown = listed(homes).find(({ thisMac }) => thisMac)!;
      expect(page(base, shown, homes)).toContain(
        ">Bots here keep working after you quit Clawtrate.<",
      );
    }
  });

  it("#4124: the phones row says until when on either side of this Mac, and as before on one alone", () => {
    const own = listed(both()).find(({ current }) => current)!;
    expect(phonesLineOf(own, "this Mac")).toBe(
      "Connect a phone to this Mac. Works while Clawtrate is open and this Mac is awake.",
    );
    expect(phonesLineOf(machine(base), "this Mac")).toBe("Connect a phone to this Mac");
    const background = listed(both(true)).find(({ current }) => current)!;
    expect(phonesLineOf(background, "this Mac")).toBe(
      "Connect a phone to this Mac. Works while this Mac is awake.",
    );
  });
});

describe("phones on this Mac's background bots", () => {
  const LETS_IN = "Let devices in";
  const REMOVES = "Remove all phones and apps";
  const ELSEWHERE = "Turning sharing off is done on studio itself.";
  const backgroundEngine = { state: "open", app: "on" } as const;
  const shut: Partial<ConnectionState> = {
    scopes: ["read", "operate", "manage"],
    phoneCodes: true,
    tunnel: { on: false, available: true },
    lan: { on: false, listening: false },
    backgroundEngine,
  };

  it("#4124: with no way in, the button that opens one stands in place of the code; then the code", () => {
    const html = page({ ...base, ...shut });
    expect(html).toContain(LETS_IN);
    expect(html).not.toContain("<code>");
    expect(html).not.toContain("Make a code");
    expect(html).toContain(REMOVES);
    const open = page({ ...base, ...shut, tunnel: { on: true, available: true } });
    expect(open).not.toContain(LETS_IN);
    expect(open).toContain("Make a code");
    expect(open).toContain(REMOVES);
    expect(open).not.toContain("Turning sharing off is done on");
  });

  it("#4124: listed beside the app's own bots it says the same, and never sends the person to another computer", () => {
    const connection = {
      ...onCode(shut),
      backgroundEngine: { ...backgroundEngine, app: "beside" as const },
      tunnel: { on: true, available: true },
    };
    const homes = [{ id: "a", name: "this Mac", kind: "code", thisMac: true, current: true }];
    const html = page(connection, machine(connection), homes as unknown as BotHome[]);
    expect(html).toContain("Make a code");
    expect(html).toContain(REMOVES);
    expect(html).not.toContain("Turning sharing off is done on");
  });

  it("#4124: another computer keeps its own words whatever runs in the background here, and so does this Mac's own engine", () => {
    const { backgroundEngine: _, ...before } = shut;
    const other = page(onCode(shut));
    expect(other).toBe(page(onCode(before)));
    expect(other).toContain(ELSEWHERE);
    const own = { ...base, ...shut, scopes: ["read", "operate", "manage", "owner"] };
    const { backgroundEngine: __, ...alone } = own;
    expect(page({ ...own, backgroundEngine: { ...backgroundEngine, app: "beside" } })).toBe(
      page(alone),
    );
    expect(page(alone)).not.toContain(REMOVES);
  });

  it("#4124: an engine from before it could make a phone's code says it isn't available yet, and removes all phones and apps all the same", () => {
    const older = page({ ...base, ...shut, phoneCodes: false });
    expect(older).toContain("Connecting a phone isn't available yet.");
    expect(older).not.toContain(LETS_IN);
    expect(older).toContain(REMOVES);
  });
});
