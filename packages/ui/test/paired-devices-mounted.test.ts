// Paired devices mounted, through the real component and the real host (`host/paired-devices.ts`)
// on a stand-in engine client: what is open belongs to one connection with one grant, a press keeps
// the list it was made on, and an answer that comes after the view was left, or after what it was
// bound to changed, does nothing more, even back on the same connection. A write already sent
// stays sent. Every name is made up.
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pairedDevicesHost,
  type DevicesOn,
} from "../../../apps/desktop/src/host/paired-devices.ts";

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
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const AT = Date.UTC(2026, 0, 1, 12, 11, 10);

/**
 * One engine and its client as the host sees it: `devices` listed (a name that differs by
 * connection, as a rename elsewhere would make it), each write counted with the connection it
 * went on, and writes held until `release` while `hold` is set.
 */
function engine() {
  const connection = {
    status: "connected",
    gatewayId: "engine-A",
    target: 0,
    hello: 1,
    connectedAt: 1,
    canAdmin: true,
  };
  const log: (string | [string, unknown])[] = [];
  const said: string[] = [];
  let hold = false;
  let release: () => void = () => {};
  const client = {
    state: { connection },
    read: async () => {
      log.push(`list@${connection.hello}`);
      return [
        {
          id: "phone-1",
          name: connection.hello === 1 ? "Phone" : "Renamed phone",
          createdAt: AT,
          lastSeenAt: AT,
          connected: true,
        },
        { id: "tablet-1", name: "Tablet", createdAt: AT, lastSeenAt: AT, connected: false },
      ];
    },
    call: async (kind: string, payload: unknown) => {
      log.push([`${kind}@${connection.hello}`, payload]);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
    },
  } as unknown as DevicesOn["client"];
  const host = pairedDevicesHost(() => ({ client, self: null }));
  bridge = {
    invoke: async (command: { type: string; stamp?: never; deviceId?: string; name?: string }) => {
      if (command.type === "pairedDevices") return host.list(() => true);
      if (command.type === "pairedDeviceRemove")
        return host.remove(command.stamp!, command.deviceId!, () => true);
      if (command.type === "pairedDeviceRename")
        return host.rename(command.stamp!, command.deviceId!, command.name!, () => true);
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  return {
    connection,
    log,
    said,
    holdWrites: () => (hold = true),
    release: () => release(),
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
    canManage: at.connection.canAdmin,
    connectedOn: `${at.connection.gatewayId} ${at.connection.target} ${at.connection.hello}`,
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
      if (change === "manage") at.connection.canAdmin = false;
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

describe("devices of the same name in the confirmation", () => {
  it("names the one pressed, and Remove carries its id", async () => {
    const at = engine();
    const invoke = bridge.invoke;
    bridge = {
      ...bridge,
      invoke: async (command: { type: string }) => {
        const answer = (await invoke(command as never)) as {
          kind: string;
          devices?: { id: string; name: string; createdAt: number }[];
        };
        if (command.type !== "pairedDevices" || answer.kind !== "listed") return answer;
        // Both called "Phone", paired 23 seconds apart in the same minute.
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
    await mount(at);
    const labels = ["phone-1", "tablet-1"].map(
      (id) => within(row(id), "device-remove")[0]!.props["aria-label"] as string,
    );
    expect(labels[0]).not.toBe(labels[1]);
    expect(labels[1]).toMatch(/^Remove Phone, paired /);
    await openRemove("tablet-1");
    const line = one("device-remove-confirm").findAllByProps({ id: "device-remove-line" })[0]!;
    expect(textOf(line)).toBe(
      `${labels[1]!.replace(/^Remove /, "")} will no longer open the bots on homelab. To use it again, pair it with a new code.`,
    );
    await confirmRemove();
    expect(at.writes()).toEqual([["device.revoke@1", { deviceId: "tablet-1" }]]);
  });
});
