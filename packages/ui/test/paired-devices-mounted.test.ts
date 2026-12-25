// Paired devices mounted, through the real component and the real host (`host/paired-devices.ts`)
// on a stand-in engine client: what is open belongs to one connection with one grant, a press keeps
// the list it was made on, and an answer that comes after the view was left, or after what it was
// bound to changed, does nothing more, even back on the same connection. A write already sent
// stays sent. Every name is made up.
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  pairedDevicesHost,
  type DevicesOn,
} from "../../../apps/desktop/src/host/paired-devices.ts";
import { EngineRefusal } from "../../engine-client/src/index.ts";

import { fullDate } from "../src/format.ts";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
/** The bridge the component is given, set by each test. */
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
const { PairedDevices } = await import("../src/setup/PairedDevices.tsx");

// The component reads where the keyboard is (`document.activeElement`); no page here, so nothing is
// focused. Where focus goes is checked in paired-devices-focus.test.ts.
const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    (globalThis as { document?: unknown }).document = { body: {}, activeElement: null };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

const AT = Date.UTC(2026, 0, 1, 12, 11, 10);

/**
 * One engine and its client as the host sees it: `devices` listed (a name that differs by
 * connection, as a rename elsewhere would make it), each write counted with the connection it
 * went on, and writes held until `release` while `hold` is set.
 */
function engine(marks: Record<string, object> = {}, self: string | null = null) {
  const connection = {
    status: "connected",
    gatewayId: "engine-A",
    target: 0,
    hello: 1,
    connectedAt: 1,
    canManage: true,
  };
  const log: (string | [string, unknown])[] = [];
  const said: string[] = [];
  let hold = false;
  let refuse: string | null = null;
  let release: () => void = () => {};
  let holdRead = false;
  let failRead = false;
  let releaseRead: () => void = () => {};
  const client = {
    state: { connection },
    read: async () => {
      log.push(`list@${connection.hello}`);
      if (failRead) {
        failRead = false;
        throw new Error("no answer");
      }
      if (holdRead) {
        holdRead = false;
        await new Promise<void>((resolve) => (releaseRead = resolve));
      }
      return [
        {
          id: "phone-1",
          name: connection.hello === 1 ? "Phone" : "Renamed phone",
          createdAt: AT,
          lastSeenAt: AT,
          connected: true,
          ...marks["phone-1"],
        },
        {
          id: "tablet-1",
          name: "Tablet",
          createdAt: AT,
          lastSeenAt: AT,
          connected: false,
          ...marks["tablet-1"],
        },
      ];
    },
    call: async (kind: string, payload: unknown) => {
      log.push([`${kind}@${connection.hello}`, payload]);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      if (refuse !== null) throw new EngineRefusal(refuse);
    },
  } as unknown as DevicesOn["client"];
  const host = pairedDevicesHost(() => ({ client, self }));
  bridge = {
    invoke: async (command: {
      type: string;
      stamp?: never;
      deviceId?: string;
      name?: string;
      mine?: boolean;
      code?: string;
    }) => {
      if (command.type === "pairedDevices") return host.list(() => true);
      if (command.type === "pairedDeviceRemove")
        return host.remove(command.stamp!, command.deviceId!, () => true);
      if (command.type === "pairedDeviceRename")
        return host.rename(command.stamp!, command.deviceId!, command.name!, () => true);
      if (command.type === "pairedDeviceMark")
        return host.mark(
          command.stamp!,
          command.deviceId!,
          command.mine!,
          command.code,
          () => true,
        );
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  return {
    connection,
    log,
    said,
    /** Whether a bot may send email, as the page knows it. */
    botsSend: true,
    /** The latest device the engine said has joined. */
    joined: undefined as string | undefined,
    holdWrites: () => (hold = true),
    refuseWrites: (why: string | null) => (refuse = why),
    release: () => release(),
    holdNextRead: () => (holdRead = true),
    failNextRead: () => (failRead = true),
    releaseRead: () => releaseRead(),
    writes: () => log.filter((each) => typeof each !== "string"),
    reads: () => log.filter((each) => typeof each === "string"),
  };
}

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

type Engine = ReturnType<typeof engine>;
const view = (at: Engine, machine = "homelab") =>
  createElement(PairedDevices, {
    machine,
    canManage: at.connection.canManage,
    connectedOn: `${at.connection.gatewayId} ${at.connection.target} ${at.connection.hello}`,
    botsSend: at.botsSend,
    computer: "Studio",
    joined: at.joined,
    announce: (text: string) => at.said.push(text),
  });
async function mount(at: Engine) {
  await act(async () => {
    tree = create(view(at));
  });
}
const rerender = (at: Engine) => act(async () => tree!.update(view(at)));
const all = (id: string) => tree!.root.findAllByProps({ "data-testid": id });
const one = (id: string) => {
  const found = all(id).filter((each) => typeof each.props.onClick === "function" || id !== "x");
  if (found.length === 0) throw new Error(`no ${id}`);
  return found[0]!;
};
const row = (id: string) =>
  tree!.root.findAllByProps({ "data-testid": "paired-device", "data-device-id": id })[0]!;
const within = (instance: Instance, id: string) => instance.findAllByProps({ "data-testid": id });
const press = (instance: Instance) =>
  act(async () => {
    (instance.props.onClick as () => void)();
  });
const textOf = (instance: Instance): string => {
  const { children } = instance.props;
  const flat = (node: unknown): string =>
    typeof node === "string" || typeof node === "number"
      ? String(node)
      : Array.isArray(node)
        ? node.map(flat).join("")
        : "";
  return flat(children);
};
/** The confirmation's Remove, which is its second button. */
const confirmRemove = () => press(one("device-remove-confirm").findAllByType("button")[1]!);
async function openRemove(id = "phone-1") {
  await press(within(row(id), "device-remove")[0]!);
  expect(all("device-remove-confirm")).toHaveLength(1);
}
async function typeName(id: string, name: string) {
  await press(within(row(id), "device-rename")[0]!);
  const field = within(row(id), "device-rename-input")[0]!;
  await act(async () =>
    (field.props.onChange as (event: unknown) => void)({ target: { value: name } }),
  );
}
const save = (id: string) =>
  act(async () => {
    const form = row(id).findAllByType("form")[0]!;
    (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
const reconnect = async (at: Engine) => {
  at.connection.hello++;
  at.connection.connectedAt++;
  await rerender(at);
};

describe("who is let in", () => {
  it("#4124: each device says when it joined, and the list says to remove any that isn't known", async () => {
    await mount(engine());
    const text = JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON());
    expect(text).toContain("Remove any you don't know.");
    expect(text).toContain(`Connected · Joined ${fullDate(AT)}`);
    expect(text.match(/Joined /g)).toHaveLength(2);
  });

  it("#4124: removing the last other device says beforehand what lets this app back in, where one waits", async () => {
    const line = "Without it, only the administrator's command on this Mac can.";
    const asked = async (self: string | null, needsWayBack: boolean) => {
      const at = engine({}, self);
      await act(async () => {
        tree = create(
          createElement(PairedDevices, { ...view(at, "this Mac").props, needsWayBack }),
        );
      });
      await openRemove();
      const said = JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON());
      await act(() => tree!.unmount());
      tree = null;
      return said.includes(line);
    };
    expect(await asked("tablet-1", true)).toBe(true);
    expect(await asked("tablet-1", false)).toBe(false);
    // This app is no device there, or not the only other one.
    expect(await asked(null, true)).toBe(false);
  });
});

it("#3617: a person's device says for good who made the code it joined with, and any other says nothing of one", async () => {
  await mount(engine({ "phone-1": { by: { name: "Noor" } } }));
  const lines = (id: string) => row(id).findAllByType("small").map(textOf);
  expect(lines("phone-1")).toEqual([`Connected · Joined ${fullDate(AT)}`, "Noor made its code."]);
  expect(lines("tablet-1")).toHaveLength(1);
});

describe("#3617: a device of the owner's that waits to be marked", () => {
  const text = () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON());
  const WAITS = "Waiting to be marked as yours";

  it("#3617: its row says that it waits, with This is mine first, and the question where its code is", async () => {
    await mount(engine({ "phone-1": { mayMark: "team", waits: true } }));
    expect(text()).toContain(`${WAITS} · Connected · Joined ${fullDate(AT)}`);
    expect(text().split(WAITS)).toHaveLength(2);
    expect(row("phone-1").findAllByType("button").map(textOf)).toEqual([
      "This is mine",
      "Rename",
      "Remove",
    ]);
    await press(within(row("phone-1"), "device-mark")[0]!);
    expect(text()).toContain(
      "Phone shows the code. If it doesn't, go to Settings › Computers there, choose Studio and press Mark as yours.",
    );
  });

  it("#3617: one that joins while the list is on screen comes onto it by itself, once nothing is open there", async () => {
    const marks: Record<string, object> = {};
    const at = engine(marks);
    at.joined = "from-before";
    await mount(at);
    // Joined before the page was opened: the list has it.
    expect(at.reads()).toHaveLength(1);
    await openRemove("tablet-1");
    marks["phone-1"] = { mayMark: "team", waits: true };
    at.joined = "phone-1";
    await rerender(at);
    // The question keeps the list it was asked on.
    expect(at.reads()).toHaveLength(1);
    await press(one("device-remove-confirm").findAllByType("button")[0]!);
    expect(at.reads()).toHaveLength(2);
    expect(text()).toContain(`${WAITS} · Connected`);
    await rerender(at);
    expect(at.reads()).toHaveLength(2);
  });

  it("#3617: one that doesn't wait reads as before", async () => {
    await mount(engine({ "phone-1": { mayMark: "alone" } }));
    expect(text()).not.toContain(WAITS);
    await press(within(row("phone-1"), "device-mark")[0]!);
    expect(text()).toContain("On Phone, go to Settings › Computers, choose Studio");
  });
});

describe("a press belongs to the list it was made on", () => {
  it("an ordinary remove on one live connection: once, with the list's stamp, said, read again", async () => {
    const at = engine();
    await mount(at);
    await openRemove();
    await confirmRemove();
    expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
    expect(at.said).toEqual(["Removed Phone"]);
    expect(at.reads()).toEqual(["list@1", "list@1"]);
    expect(all("device-remove-confirm")).toHaveLength(0);
  });

  it("an ordinary rename on one live connection: once, said, read again", async () => {
    const at = engine();
    await mount(at);
    await typeName("tablet-1", "Kitchen tablet");
    await save("tablet-1");
    expect(at.writes()).toEqual([
      ["device.rename@1", { deviceId: "tablet-1", name: "Kitchen tablet" }],
    ]);
    expect(at.said).toEqual(["Renamed to Kitchen tablet"]);
    expect(at.reads()).toEqual(["list@1", "list@1"]);
  });

  for (const back of [false, true])
    it(`an old Remove confirmation across a reconnect${back ? ", and back" : ""}: gone, nothing sent or said`, async () => {
      const at = engine();
      await mount(at);
      await openRemove();
      await reconnect(at);
      if (back) {
        at.connection.hello = 1;
        await rerender(at);
      }
      expect(all("device-remove-confirm")).toHaveLength(0);
      expect(at.writes()).toEqual([]);
      expect(at.said).toEqual([]);
    });

  for (const back of [false, true])
    it(`an old name being typed across a reconnect${back ? ", and back" : ""}: gone, not carried, nothing sent`, async () => {
      const at = engine();
      await mount(at);
      await typeName("phone-1", "New name");
      await reconnect(at);
      if (back) {
        at.connection.hello = 1;
        await rerender(at);
      }
      expect(all("device-rename-input")).toHaveLength(0);
      // A Rename pressed again starts from the name as listed, not the old draft.
      await press(within(row("phone-1"), "device-rename")[0]!);
      expect(within(row("phone-1"), "device-rename-input")[0]!.props.value).not.toBe("New name");
      expect(at.writes()).toEqual([]);
    });

  for (const back of [false, true])
    it(`a removal sent, the view left, then its answer${back ? " back on the same connection" : ""}: the one write, nothing after`, async () => {
      const at = engine();
      await mount(at);
      at.holdWrites();
      await openRemove();
      await confirmRemove();
      await act(() => tree!.unmount());
      tree = null;
      if (back) {
        at.connection.hello = 1;
        await mount(at);
      } else at.connection.hello = 2;
      const readsBefore = at.reads().length;
      await act(async () => at.release());
      expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
      expect(at.said).toEqual([]);
      expect(at.reads()).toHaveLength(readsBefore);
      if (back) {
        expect(all("paired-devices-note")).toHaveLength(0);
        expect(all("device-remove-confirm")).toHaveLength(0);
      }
    });

  it("a removal sent, then a reconnect, then its answer: the one write, no line, no announcement", async () => {
    const at = engine();
    await mount(at);
    at.holdWrites();
    await openRemove();
    await confirmRemove();
    await reconnect(at);
    const readsBefore = at.reads().length;
    await act(async () => at.release());
    expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
    expect(at.said).toEqual([]);
    expect(at.reads()).toHaveLength(readsBefore);
    expect(all("paired-devices-note")).toHaveLength(0);
  });

  for (const change of ["manage", "target"] as const)
    it(`a change of ${change}: the confirmation and the field close, nothing sent`, async () => {
      const at = engine();
      await mount(at);
      await openRemove("phone-1");
      if (change === "manage") at.connection.canManage = false;
      else at.connection.target++;
      await rerender(at);
      expect(all("device-remove-confirm")).toHaveLength(0);
      expect(at.writes()).toEqual([]);
      if (change === "manage") {
        expect(all("paired-devices-not-allowed")).toHaveLength(1);
        return;
      }
      await typeName("tablet-1", "Other");
      at.connection.target++;
      await rerender(at);
      expect(all("device-rename-input")).toHaveLength(0);
      expect(at.writes()).toEqual([]);
    });
});

describe("an answer that never came", () => {
  it("a rejected press is not known: never Nothing changed, the list read again, no resend", async () => {
    const at = engine();
    const invoke = bridge.invoke;
    let sent = 0;
    bridge = {
      ...bridge,
      invoke: (command: { type: string }) =>
        command.type === "pairedDeviceRemove"
          ? (sent++, Promise.reject(new Error("no answer")))
          : invoke(command as never),
    } as ClawtrateBridge;
    await mount(at);
    await openRemove();
    await confirmRemove();
    const note = one("paired-devices-note");
    expect(textOf(note)).toBe("Clawtrate couldn't confirm whether Phone was removed.");
    expect(textOf(note)).not.toContain("Nothing changed");
    expect(sent).toBe(1);
    expect(at.reads()).toEqual(["list@1", "list@1"]);
    expect(at.said).toEqual([]);
  });
});

describe("#4146: the owner's own devices", () => {
  const line = () =>
    textOf(one("device-mark-confirm").findAllByProps({ id: "device-mark-line" })[0]!);
  const ASKS =
    "Say yes only if nobody else uses it. It can do what only you can, such as approve emails your bots write and connect your other computers.";
  const OFF = "Sending email turns off for all your bots until you turn it on again.";
  const field = () => one("device-mark-code");
  const type = (value: string) =>
    act(async () => (field().props.onChange as (event: unknown) => void)({ target: { value } }));
  const yes = () => one("device-mark-confirm").findAllByType("button")[1]!;
  const alert = () => one("device-mark-confirm").findAllByProps({ role: "alert" })[0];

  it("#4146: This is mine asks once, and only Yes says so to the engine", async () => {
    const marks: Record<string, object> = { "phone-1": { mayMark: "alone" } };
    const at = engine(marks);
    await mount(at);
    const mark = () => within(row("phone-1"), "device-mark")[0]!;
    // A device that belongs to someone else has no such button.
    expect(within(row("tablet-1"), "device-mark")).toEqual([]);
    expect(mark().props["aria-label"]).toBe("This is mine: Phone");
    await press(mark());
    expect(line()).toBe(`${ASKS} ${OFF}`);
    const [cancel, sure] = one("device-mark-confirm").findAllByType("button");
    expect([cancel, sure].map((each) => textOf(each!))).toEqual(["Cancel", "Yes, it's mine"]);
    await press(cancel!);
    expect(all("device-mark-confirm")).toEqual([]);
    expect(at.writes()).toEqual([]);
    await press(mark());
    // The code that device shows, as a person types it: without one, nothing goes.
    expect(field().props["aria-label"]).toBe("Code from Phone");
    const hint = one("device-mark-confirm").findAllByProps({ id: "device-mark-hint" })[0]!;
    expect(textOf(hint)).toBe(
      "On Phone, go to Settings › Computers, choose Studio and press Mark as yours. If the button isn't there, update Clawtrate on Phone.",
    );
    await press(yes());
    expect(textOf(alert()!)).toBe("Type the 8 letters and numbers it shows.");
    expect(at.writes()).toEqual([]);
    await type("abcd-2 345");
    expect(alert()).toBeUndefined();
    marks["phone-1"] = { ownerDevice: true };
    await press(yes());
    expect(at.writes()).toEqual([
      ["device.owner.set@1", { deviceId: "phone-1", ownerDevice: true, code: "ABCD2345" }],
    ]);
    expect(at.said).toEqual(["Phone is marked as yours"]);
    expect(all("device-mark-confirm")).toEqual([]);
    // Its row, read again, begins with Yours; and Not mine asks nothing.
    const said = () => textOf(row("phone-1").findAllByType("small")[0]!);
    expect(said()).toMatch(/^Yours · Connected · Joined /);
    expect(textOf(mark())).toBe("Not mine");
    marks["phone-1"] = { mayMark: "alone" };
    await press(mark());
    expect(all("device-mark-confirm")).toEqual([]);
    expect(at.writes()[1]).toEqual([
      "device.owner.set@1",
      { deviceId: "phone-1", ownerDevice: false },
    ]);
    expect(at.said[1]).toBe("Phone isn't marked as yours any more");
    expect(said()).toMatch(/^Connected · Joined /);
  });

  it("#4146: with a team the question says what else it gives", async () => {
    await mount(engine({ "phone-1": { mayMark: "team" } }));
    await press(within(row("phone-1"), "device-mark")[0]!);
    expect(line()).toBe(
      `${ASKS} It can also have your bots read the accounts you connected, and manage your team and bots as you. ${OFF}`,
    );
  });

  it("#4146: while no bot may send, the question says nothing of sending email", async () => {
    const at = engine({ "phone-1": { mayMark: "alone" } });
    at.botsSend = false;
    await mount(at);
    await press(within(row("phone-1"), "device-mark")[0]!);
    expect(line()).toBe(ASKS);
  });

  it("#4146: a code no device is waiting with keeps the question open to type it again", async () => {
    const marks: Record<string, object> = { "phone-1": { mayMark: "alone" } };
    const at = engine(marks);
    await mount(at);
    await press(within(row("phone-1"), "device-mark")[0]!);
    await type("ABCD2345");
    at.refuseWrites("No device is waiting with that code. Nothing changed.");
    const reads = at.reads().length;
    await press(yes());
    expect(textOf(alert()!)).toBe("No device is waiting with that code. Nothing changed.");
    expect(at.reads()).toHaveLength(reads);
    expect(at.said).toEqual([]);
    at.refuseWrites(null);
    await type("ABCD2346");
    marks["phone-1"] = { ownerDevice: true };
    await press(yes());
    expect(all("device-mark-confirm")).toEqual([]);
    expect(at.said).toEqual(["Phone is marked as yours"]);
    // Asked again later, it holds nothing of the last code.
    marks["phone-1"] = { mayMark: "alone" };
    await press(within(row("phone-1"), "device-mark")[0]!);
    await press(within(row("phone-1"), "device-mark")[0]!);
    expect(field().props.value).toBe("");
  });

  it("#4146: an iPhone marked before stays marked, and Not mine takes it back", async () => {
    const marks: Record<string, object> = { "phone-1": { ownerDevice: true } };
    const at = engine(marks);
    await mount(at);
    const smalls = () => row("phone-1").findAllByType("small").map(textOf);
    expect(smalls()[0]).toMatch(/^Yours · Connected · Joined /);
    expect(smalls().join()).not.toContain("newer version");
    const mark = within(row("phone-1"), "device-mark")[0]!;
    expect(textOf(mark)).toBe("Not mine");
    marks["phone-1"] = { mayMark: "alone", iphone: true };
    await press(mark);
    expect(at.writes()).toEqual([
      ["device.owner.set@1", { deviceId: "phone-1", ownerDevice: false }],
    ]);
    expect(at.said).toEqual(["Phone isn't marked as yours any more"]);
    expect(within(row("phone-1"), "device-mark")).toEqual([]);
  });

  it("#4146: from another computer a marked device says Yours, and Not mine takes that back with no question", async () => {
    const marks: Record<string, object> = { "phone-1": { mayUnmark: true } };
    const at = engine(marks, "tablet-1");
    await mount(at);
    const first = () => textOf(row("phone-1").findAllByType("small")[0]!);
    expect(first()).toMatch(/^Yours · Connected · Joined /);
    // This app's own row says nothing of its mark here, and no other can be marked from here.
    expect(within(row("tablet-1"), "device-mark")).toEqual([]);
    const mark = within(row("phone-1"), "device-mark")[0]!;
    expect(textOf(mark)).toBe("Not mine");
    expect(mark.props["aria-label"]).toBe("Not mine: Phone");
    delete marks["phone-1"];
    await press(mark);
    expect(all("device-mark-confirm")).toEqual([]);
    expect(at.writes()).toEqual([["device.owner.unmark@1", { deviceId: "phone-1" }]]);
    expect(at.said).toEqual(["Phone isn't marked as yours any more"]);
    expect(first()).toMatch(/^Connected · Joined /);
    expect(within(row("phone-1"), "device-mark")).toEqual([]);
  });

  const NEWER = "This iPhone can't be marked as yours yet. It needs a newer version of the app.";
  const OPEN_IT = "To mark this iPhone as yours, open Clawtrate on it first.";
  const smalls = (id = "phone-1") => row(id).findAllByType("small").map(textOf);

  // "phone-1" is connected, "tablet-1" isn't.
  for (const [what, id, markCode, says] of [
    ["connected, its app can't show a code", "phone-1", false, NEWER],
    ["not connected, and its app hasn't said", "tablet-1", false, OPEN_IT],
    ["on an engine from before, connected", "phone-1", undefined, NEWER],
    ["on an engine from before, not connected", "tablet-1", undefined, NEWER],
  ] as const)
    it(`#4146: an unmarked iPhone is offered no This is mine, and its row says what it needs: ${what}`, async () => {
      await mount(engine({ [id]: { mayMark: "team", iphone: true, markCode } }));
      expect(within(row(id), "device-mark")).toEqual([]);
      expect(smalls(id).filter((said) => [NEWER, OPEN_IT].includes(said))).toEqual([says]);
    });

  for (const [what, id] of [
    ["connected", "phone-1"],
    ["not connected now", "tablet-1"],
  ] as const)
    it(`#4146: an iPhone whose app can show a code is marked with it, as any other device: ${what}`, async () => {
      const at = engine({ [id]: { mayMark: "alone", iphone: true, markCode: true } });
      await mount(at);
      expect(smalls(id).join()).not.toMatch(/newer version|open Clawtrate/);
      const mark = within(row(id), "device-mark")[0]!;
      expect(textOf(mark)).toBe("This is mine");
      await press(mark);
      expect(line()).toBe(`${ASKS} ${OFF}`);
      await type("abcd 2345");
      await press(yes());
      expect(at.writes()).toEqual([
        ["device.owner.set@1", { deviceId: id, ownerDevice: true, code: "ABCD2345" }],
      ]);
    });

  it("#4146: once its app is opened, an iPhone's row offers This is mine by itself, with no read under a press", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const wait = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
    const marks: Record<string, object> = {
      "phone-1": { mayMark: "alone", iphone: true, markCode: false, connected: false },
    };
    const at = engine(marks);
    await mount(at);
    expect(smalls()).toContain(OPEN_IT);
    await openRemove();
    await wait();
    expect(at.reads()).toHaveLength(1);
    await press(one("device-remove-confirm").findAllByType("button")[0]!);
    // One that can't be read leaves the list as it is.
    at.failNextRead();
    await wait();
    expect(at.reads()).toHaveLength(2);
    expect(smalls()).toContain(OPEN_IT);
    marks["phone-1"] = { mayMark: "alone", iphone: true, markCode: true };
    await wait();
    expect(textOf(within(row("phone-1"), "device-mark")[0]!)).toBe("This is mine");
    // Nothing waits any more: it isn't read again.
    await wait();
    expect(at.reads()).toHaveLength(3);
  });
});

describe("devices of the same name in the confirmation", () => {
  /** Both called "Phone", paired 23 seconds apart in the same minute. */
  const twoPhones = () => {
    const invoke = bridge.invoke;
    bridge = {
      ...bridge,
      invoke: async (command: { type: string }) => {
        const answer = (await invoke(command as never)) as {
          kind: string;
          devices?: { id: string; name: string; createdAt: number }[];
        };
        if (command.type !== "pairedDevices" || answer.kind !== "listed") return answer;
        return {
          ...answer,
          devices: answer.devices!.map((device) =>
            device.id === "tablet-1"
              ? { ...device, name: "Phone", createdAt: AT + 23_000 }
              : device,
          ),
        };
      },
    } as ClawtrateBridge;
  };

  it("names the one pressed, and Remove carries its id", async () => {
    const at = engine();
    twoPhones();
    await mount(at);
    const labels = ["phone-1", "tablet-1"].map(
      (id) => within(row(id), "device-remove")[0]!.props["aria-label"] as string,
    );
    expect(labels[0]).not.toBe(labels[1]);
    expect(labels[1]).toMatch(/^Remove Phone, joined /);
    await openRemove("tablet-1");
    const line = one("device-remove-confirm").findAllByProps({ id: "device-remove-line" })[0]!;
    expect(textOf(line)).toBe(
      `${labels[1]!.replace(/^Remove /, "")}, will no longer open the bots on homelab. To use it again, pair it with a new code.`,
    );
    await confirmRemove();
    expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "tablet-1" }]]);
  });

  it("#4146: the question whether one is yours tells it from the other", async () => {
    const at = engine({ "phone-1": { mayMark: "alone" }, "tablet-1": { mayMark: "alone" } });
    twoPhones();
    await mount(at);
    const mark = within(row("tablet-1"), "device-mark")[0]!;
    const which = String(mark.props["aria-label"]).replace("This is mine: ", "");
    expect(which).toMatch(/^Phone, joined /);
    await press(mark);
    const title = one("device-mark-confirm").findAllByProps({ id: "device-mark-title" })[0]!;
    expect(textOf(title)).toBe(`Is ${which}, yours?`);
  });
});

describe("one write at a time, through the list read after it", () => {
  const disabled = (instance: Instance) => instance.props["aria-disabled"] === true;
  const removes = (at: Engine) =>
    at.writes().filter(([kind]) => String(kind).startsWith("device.revoke"));
  const renames = (at: Engine) =>
    at.writes().filter(([kind]) => String(kind).startsWith("device.rename"));

  for (const held of ["its reply", "the list read after it"] as const)
    it(`a rename with ${held} held: no other Rename or Remove starts, its name stays as sent, then all comes back`, async () => {
      const at = engine();
      await mount(at);
      await typeName("tablet-1", "Kitchen tablet");
      if (held === "its reply") at.holdWrites();
      else at.holdNextRead();
      await save("tablet-1");
      // The name being saved stays as it was sent: nothing typed now is taken.
      const field = within(row("tablet-1"), "device-rename-input")[0]!;
      expect(field.props.readOnly).toBe(true);
      await act(async () =>
        (field.props.onChange as (event: unknown) => void)({ target: { value: "Something else" } }),
      );
      expect(within(row("tablet-1"), "device-rename-input")[0]!.props.value).toBe("Kitchen tablet");
      // Another row's Remove and Rename say they can't be pressed, and pressing them starts nothing.
      const remove = within(row("phone-1"), "device-remove")[0]!;
      const rename = within(row("phone-1"), "device-rename")[0]!;
      expect([disabled(remove), disabled(rename)]).toEqual([true, true]);
      await press(remove);
      await press(rename);
      expect(all("device-remove-confirm")).toHaveLength(0);
      expect(within(row("phone-1"), "device-rename-input")).toHaveLength(0);
      expect(renames(at)).toHaveLength(1);
      expect(removes(at)).toEqual([]);
      // Released: the list is in, the buttons come back, and Remove asks first, sending nothing.
      await act(async () => (held === "its reply" ? at.release() : at.releaseRead()));
      const back = within(row("phone-1"), "device-remove")[0]!;
      expect(disabled(back)).toBe(false);
      await press(back);
      const confirm = one("device-remove-confirm");
      expect(textOf(confirm.findAllByType("button")[1]!)).toBe("Remove");
      expect(confirm.findAllByType("button")[0]!.props.disabled).toBe(false);
      expect(removes(at)).toEqual([]);
      expect(renames(at)).toHaveLength(1);
      await confirmRemove();
      expect(removes(at)).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
    });

  it("a removal with its reply held: only the confirmed one says Removing…, and no Rename starts", async () => {
    const at = engine();
    await mount(at);
    at.holdWrites();
    await openRemove("phone-1");
    // Not yet confirmed: no progress shown.
    expect(textOf(one("device-remove-confirm").findAllByType("button")[1]!)).toBe("Remove");
    await confirmRemove();
    expect(textOf(one("device-remove-confirm").findAllByType("button")[1]!)).toBe("Removing…");
    const rename = within(row("tablet-1"), "device-rename")[0]!;
    expect(disabled(rename)).toBe(true);
    await press(rename);
    expect(within(row("tablet-1"), "device-rename-input")).toHaveLength(0);
    await act(async () => at.release());
    expect(removes(at)).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
    expect(renames(at)).toEqual([]);
  });

  it("a name field left unchanged on another row while a removal goes: held as it is, Save does nothing, then closed with nothing sent", async () => {
    const at = engine();
    await mount(at);
    // Rename opened, nothing typed: it holds nothing back.
    await press(within(row("tablet-1"), "device-rename")[0]!);
    expect(disabled(within(row("phone-1"), "device-remove")[0]!)).toBe(false);
    at.holdWrites();
    await openRemove("phone-1");
    await confirmRemove();
    const field = within(row("tablet-1"), "device-rename-input")[0]!;
    expect(field.props.readOnly).toBe(true);
    await save("tablet-1");
    expect(renames(at)).toEqual([]);
    await act(async () => at.release());
    expect(within(row("tablet-1"), "device-rename-input")).toHaveLength(0);
    expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "phone-1" }]]);
  });

  it("a changed name not yet saved: another row's Rename and Remove can't be pressed, start nothing, and the name stays until its own Cancel", async () => {
    const at = engine();
    await mount(at);
    await typeName("tablet-1", "Kitchen tablet");
    const rename = within(row("phone-1"), "device-rename")[0]!;
    const remove = within(row("phone-1"), "device-remove")[0]!;
    expect([disabled(rename), disabled(remove)]).toEqual([true, true]);
    await press(rename);
    await press(within(row("phone-1"), "device-remove")[0]!);
    expect(all("device-remove-confirm")).toHaveLength(0);
    expect(within(row("phone-1"), "device-rename-input")).toHaveLength(0);
    expect(at.writes()).toEqual([]);
    expect(within(row("tablet-1"), "device-rename-input")[0]!.props.value).toBe("Kitchen tablet");
    // Its own Cancel: the other row's buttons come back, and Remove asks first, sending nothing.
    const cancel = row("tablet-1")
      .findAllByType("button")
      .find((button) => textOf(button) === "Cancel")!;
    await press(cancel);
    const back = within(row("phone-1"), "device-remove")[0]!;
    expect(disabled(back)).toBe(false);
    await press(back);
    const confirm = one("device-remove-confirm");
    // Cancel is the one the dialog focuses as it opens.
    expect(confirm.findAllByType("button")[0]!.props["data-b-focus"]).toBe(true);
    expect(textOf(confirm.findAllByType("button")[0]!)).toBe("Cancel");
    expect(at.writes()).toEqual([]);
  });
});
