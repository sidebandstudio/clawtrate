// Paired devices, where the keyboard goes once a device's name field closes (#2700): after a
// confirmed Save, or Cancel, back to that same device's Rename, found by its id; to the group's
// heading once its row is gone; and nowhere at all when the person put focus somewhere else or left
// the page. Mounted through the real component and the real host on a stand-in engine client, with
// stand-ins for the elements that take focus: the page here has no layout, so when the field closes
// the test puts focus on the page body itself, as a browser does. Every name is made up.
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  pairedDevicesHost,
  type DevicesOn,
} from "../../../apps/desktop/src/host/paired-devices.ts";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
type Element = { type: string; props: Record<string, unknown> };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(element: Element): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
/** The bridge the component is given, set by each test. */
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
const { PairedDevices } = await import("../src/setup/PairedDevices.tsx");

/** An element that takes focus: what it was drawn with, and how often it was focused. */
type Focusable = { type: string; props: Record<string, unknown>; focused: number; focus(): void };
/** The page's focus, as `document.activeElement` gives it. */
const page = { body: { type: "body" } as object, activeElement: null as object | null };
const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument) (globalThis as { document?: unknown }).document = page;
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});
let focusables: Focusable[] = [];
const nodeMock = (element: Element): Focusable => {
  const node: Focusable = {
    type: element.type,
    props: element.props,
    focused: 0,
    focus() {
      node.focused += 1;
      page.activeElement = node;
    },
  };
  focusables.push(node);
  return node;
};

const AT = Date.UTC(2026, 0, 1, 12, 11, 10);

/**
 * One engine: two devices of one name, paired seconds apart, and a third; a rename takes effect,
 * and a device `gone` is no longer listed. Writes held until `release` while `hold` is set.
 */
function engine() {
  const connection = {
    status: "connected",
    gatewayId: "engine-A",
    target: 0,
    hello: 1,
    connectedAt: 1,
    canManage: true,
  };
  const devices = [
    { id: "ipad-1", name: "Kitchen iPad", createdAt: AT, lastSeenAt: AT, connected: true },
    { id: "ipad-2", name: "Kitchen iPad", createdAt: AT + 4_000, lastSeenAt: AT, connected: false },
    { id: "laptop-1", name: "Studio laptop", createdAt: AT, lastSeenAt: AT, connected: false },
  ];
  const said: string[] = [];
  const gone = new Set<string>();
  /** Marked as the owner's, as another computer of theirs is told. */
  const marked = new Set<string>();
  let hold = false;
  let release: () => void = () => {};
  let holdRead = false;
  let releaseRead: () => void = () => {};
  const client = {
    state: { connection },
    read: async () => {
      if (holdRead) {
        holdRead = false;
        await new Promise<void>((resolve) => (releaseRead = resolve));
      }
      return devices
        .filter((device) => !gone.has(device.id))
        .map((d) => ({ ...d, ...(marked.has(d.id) && { mayUnmark: true }) }));
    },
    call: async (kind: string, payload: { deviceId: string; name?: string }) => {
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      const device = devices.find((each) => each.id === payload.deviceId)!;
      if (kind === "device.rename") device.name = payload.name!;
      if (kind === "device.owner.unmark") marked.delete(device.id);
    },
  } as unknown as DevicesOn["client"];
  const host = pairedDevicesHost(() => ({ client, self: null }));
  bridge = {
    invoke: async (command: { type: string; stamp?: never; deviceId?: string; name?: string }) => {
      if (command.type === "pairedDevices") return host.list(() => true);
      if (command.type === "pairedDeviceRename")
        return host.rename(command.stamp!, command.deviceId!, command.name!, () => true);
      if (command.type === "pairedDeviceMark")
        return host.mark(command.stamp!, command.deviceId!, false, undefined, () => true);
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  return {
    connection,
    said,
    gone,
    marked,
    holdWrites: () => (hold = true),
    release: () => release(),
    holdNextRead: () => (holdRead = true),
    releaseRead: () => releaseRead(),
  };
}

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  focusables = [];
  page.activeElement = null;
});

type Engine = ReturnType<typeof engine>;
const view = (at: Engine, opened = false) =>
  createElement(PairedDevices, {
    opened,
    machine: "homelab",
    canManage: at.connection.canManage,
    connectedOn: `${at.connection.gatewayId} ${at.connection.target} ${at.connection.hello}`,
    announce: (text: string) => at.said.push(text),
  });
async function mount(at: Engine, opened = false) {
  await act(async () => {
    tree = create(view(at, opened), { createNodeMock: nodeMock });
  });
}
const row = (id: string) =>
  tree!.root.findAllByProps({ "data-testid": "paired-device", "data-device-id": id })[0];
const within = (instance: Instance, id: string) => instance.findAllByProps({ "data-testid": id });
const press = (instance: Instance) =>
  act(async () => {
    (instance.props.onClick as () => void)();
  });
async function typeName(id: string, name: string) {
  await press(within(row(id)!, "device-rename")[0]!);
  const field = within(row(id)!, "device-rename-input")[0]!;
  await act(async () =>
    (field.props.onChange as (event: unknown) => void)({ target: { value: name } }),
  );
}
const save = (id: string) =>
  act(async () => {
    const form = row(id)!.findAllByType("form")[0]!;
    (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
/** The element focused now: what it was drawn with. */
const focusedNow = () => (page.activeElement as Focusable | null)?.props ?? null;
/** The Rename button drawn now in the row of device `id`. */
const renameOf = (id: string) => within(row(id)!, "device-rename")[0]!.props;
/** The element focused is the Rename button of device `id`: its kind and its own label. */
const renameFocused = (id: string) => {
  const focused = focusedNow();
  expect(focused?.["data-testid"]).toBe("device-rename");
  expect(focused?.["aria-label"]).toBe(renameOf(id)["aria-label"]);
};

describe("Paired devices: where the keyboard goes after a name field closes (#2700)", () => {
  it("#2700: a confirmed Save goes back to that device's own Rename, by its id, with two devices of one name; said once", async () => {
    const at = engine();
    await mount(at);
    await typeName("ipad-2", "Hall iPad");
    // The field is where the person typed; closing it leaves the keyboard on the page body.
    page.activeElement = page.body;
    await save("ipad-2");
    expect(at.said).toEqual(["Renamed to Hall iPad"]);
    renameFocused("ipad-2");
    expect(focusedNow()?.["aria-label"]).toBe("Rename Hall iPad");
    expect(focusedNow()?.["aria-label"]).not.toBe(renameOf("ipad-1")["aria-label"]);
  });

  it("#2700: its row gone by the time the list is read again, the keyboard goes to the Paired devices heading", async () => {
    const at = engine();
    await mount(at);
    await typeName("ipad-2", "Hall iPad");
    at.gone.add("ipad-2");
    page.activeElement = page.body;
    await save("ipad-2");
    expect(row("ipad-2")).toBeUndefined();
    expect(focusedNow()).toMatchObject({ id: "paired-devices-title" });
    expect(at.said).toEqual(["Renamed to Hall iPad"]);
  });

  it("#2700: focus the person put somewhere else while it saved stays there", async () => {
    const at = engine();
    await mount(at);
    await typeName("ipad-2", "Hall iPad");
    at.holdWrites();
    await save("ipad-2");
    const elsewhere = { type: "input", props: { "aria-label": "Search" } };
    page.activeElement = elsewhere;
    await act(async () => at.release());
    expect(page.activeElement).toBe(elsewhere);
    expect(focusables.some((node) => node.focused > 0)).toBe(false);
    expect(at.said).toEqual(["Renamed to Hall iPad"]);
  });

  it("#2700: the page left while it saved: nothing is focused", async () => {
    const at = engine();
    await mount(at);
    await typeName("ipad-2", "Hall iPad");
    at.holdWrites();
    await save("ipad-2");
    await act(() => tree!.unmount());
    tree = null;
    page.activeElement = page.body;
    await act(async () => at.release());
    expect(page.activeElement).toBe(page.body);
    expect(focusables.some((node) => node.focused > 0)).toBe(false);
  });

  for (const how of ["Cancel", "Escape"] as const)
    it(`#2700: ${how} goes back to that device's own Rename, by its id; nothing sent or said`, async () => {
      const at = engine();
      await mount(at);
      await typeName("ipad-2", "Hall iPad");
      page.activeElement = page.body;
      if (how === "Cancel") {
        const cancel = row("ipad-2")!
          .findAllByType("button")
          .find((button) => button.props.type === "button")!;
        await press(cancel);
      } else {
        const field = within(row("ipad-2")!, "device-rename-input")[0]!;
        await act(async () =>
          (field.props.onKeyDown as (event: unknown) => void)({
            key: "Escape",
            preventDefault() {},
            stopPropagation() {},
          }),
        );
      }
      expect(within(row("ipad-2")!, "device-rename-input")).toHaveLength(0);
      renameFocused("ipad-2");
      expect(at.said).toEqual([]);
    });

  /**
   * Every other way the field closes, and the two kept as they were. `outcome` is the host's answer
   * to the rename (thrown: no answer at all); `listAfter` fails the list read after it.
   */
  const closes: {
    name: string;
    typed: string;
    outcome?: "refused" | "unknown" | "gone" | "stale" | "name";
    listAfter?: "failed";
    writes: number;
    focus: "rename" | "heading" | "field" | "elsewhere";
  }[] = [
    {
      name: "Save with the same name closes as Cancel does",
      typed: "Kitchen iPad",
      writes: 0,
      focus: "rename",
    },
    {
      name: "Save with the same name once trimmed closes as Cancel does",
      typed: "  Kitchen iPad ",
      writes: 0,
      focus: "rename",
    },
    {
      name: "refused for a reason other than its name",
      typed: "Hall iPad",
      outcome: "refused",
      writes: 1,
      focus: "rename",
    },
    {
      name: "its outcome unknown",
      typed: "Hall iPad",
      outcome: "unknown",
      writes: 1,
      focus: "rename",
    },
    {
      name: "its outcome unknown, and the list then not read",
      typed: "Hall iPad",
      outcome: "unknown",
      listAfter: "failed",
      writes: 1,
      focus: "heading",
    },
    { name: "the device gone", typed: "Hall iPad", outcome: "gone", writes: 1, focus: "heading" },
    {
      name: "the list changed under it (stale)",
      typed: "Hall iPad",
      outcome: "stale",
      writes: 1,
      focus: "rename",
    },
    {
      name: "refused for its name: the field stays open",
      typed: "Hall iPad",
      outcome: "name",
      writes: 1,
      focus: "field",
    },
    {
      name: "its outcome unknown, with focus put elsewhere",
      typed: "Hall iPad",
      outcome: "unknown",
      writes: 1,
      focus: "elsewhere",
    },
  ];
  for (const each of closes)
    it(`#2700: ${each.name}: ${each.focus === "rename" ? "back to that device's Rename" : each.focus === "heading" ? "to the heading" : each.focus === "field" ? "focus stays in the field" : "focus left where it was"}; no extra write, nothing said`, async () => {
      const at = engine();
      await mount(at);
      const asked = bridge.invoke.bind(bridge);
      let writes = 0;
      bridge.invoke = (async (command: { type: string }) => {
        if (command.type === "pairedDeviceRename") {
          writes += 1;
          if (each.outcome === "unknown") throw new Error("No answer came.");
          if (each.outcome === "stale") return { kind: "stale" };
          if (each.outcome === "gone") at.gone.add("ipad-2");
          if (each.outcome !== undefined)
            return { kind: "failed", reason: each.outcome === "refused" ? "other" : each.outcome };
        }
        if (command.type === "pairedDevices" && writes > 0 && each.listAfter === "failed")
          throw new Error("The list didn't come back.");
        return asked(command as never);
      }) as typeof bridge.invoke;
      await typeName("ipad-2", each.typed);
      const elsewhere = { type: "input", props: { "aria-label": "Search" } };
      page.activeElement = each.focus === "elsewhere" ? elsewhere : page.body;
      await save("ipad-2");
      expect(writes).toBe(each.writes);
      expect(at.said).toEqual([]);
      if (each.focus === "field") {
        expect(within(row("ipad-2")!, "device-rename-input")).toHaveLength(1);
        expect(focusables.some((node) => node.focused > 0)).toBe(false);
      } else if (each.focus === "elsewhere") {
        expect(page.activeElement).toBe(elsewhere);
        expect(focusables.some((node) => node.focused > 0)).toBe(false);
      } else if (each.focus === "heading") {
        expect(focusedNow()).toMatchObject({ id: "paired-devices-title" });
      } else {
        renameFocused("ipad-2");
      }
    });

  it("#2700: a return not made at once is never made later: focus reaching the page body afterwards, then any drawing, moves nothing", async () => {
    const at = engine();
    await mount(at);
    await typeName("ipad-2", "Hall iPad");
    at.holdWrites();
    await save("ipad-2");
    const elsewhere = { type: "input", props: { "aria-label": "Search" } };
    page.activeElement = elsewhere;
    await act(async () => at.release());
    expect(page.activeElement).toBe(elsewhere);
    // Later, focus reaches the page body some other way (a dialog closing), and the list is drawn
    // again for something else: nothing is focused.
    page.activeElement = page.body;
    await act(async () => tree!.update(view(at)));
    await act(async () => tree!.update(view(at)));
    expect(page.activeElement).toBe(page.body);
    expect(focusables.some((node) => node.focused > 0)).toBe(false);
  });

  // The list read after the Save answers, and the field's close is set; before it is drawn, the
  // connection changes or the grant to manage devices is lost: nothing on the new one takes focus.
  for (const change of ["the same connection", "another connection", "the grant lost"] as const)
    it(`#2700: the list read after a Save answers, then ${change} before the close is drawn: ${change === "the same connection" ? "back to that device's Rename" : "nothing takes focus, not even the heading"}`, async () => {
      const at = engine();
      await mount(at);
      await typeName("ipad-2", "Hall iPad");
      page.activeElement = page.body;
      at.holdNextRead();
      await save("ipad-2");
      expect(within(row("ipad-2")!, "device-rename-input")).toHaveLength(1);
      await act(async () => {
        at.releaseRead();
        // Let the answer reach the page's own handling, all inside one drawing.
        for (let n = 0; n < 30; n += 1) await Promise.resolve();
        if (change === "another connection") at.connection.hello += 1;
        if (change === "the grant lost") at.connection.canManage = false;
        tree!.update(view(at));
      });
      expect(at.said).toEqual(["Renamed to Hall iPad"]);
      if (change === "the same connection") {
        renameFocused("ipad-2");
      } else {
        expect(page.activeElement).toBe(page.body);
        expect(focusables.some((node) => node.focused > 0)).toBe(false);
      }
    });
});

describe("Paired devices: where the keyboard goes once Not mine is gone from its row (#4146)", () => {
  const unmark = async (at: Engine, id: string, focus: object, meanwhile = () => {}) => {
    at.marked.add(id);
    await mount(at);
    page.activeElement = focus;
    at.holdWrites();
    await press(within(row(id)!, "device-mark")[0]!);
    // Not before it is through.
    expect(page.activeElement).toBe(focus);
    meanwhile();
    await act(async () => at.release());
  };

  it("#4146: to the Rename of that same device, and to the heading once its row is gone", async () => {
    await unmark(engine(), "ipad-2", page.body);
    expect(within(row("ipad-2")!, "device-mark")).toEqual([]);
    renameFocused("ipad-2");
    await act(() => tree!.unmount());
    const at = engine();
    await unmark(at, "ipad-1", page.body, () => at.gone.add("ipad-1"));
    expect(row("ipad-1")).toBeUndefined();
    expect(focusedNow()).toMatchObject({ id: "paired-devices-title" });
  });

  it("#4146: focus the person put somewhere else meanwhile stays there", async () => {
    const elsewhere = { type: "input", props: { "aria-label": "Search" } };
    await unmark(engine(), "ipad-2", elsewhere);
    expect(page.activeElement).toBe(elsewhere);
  });
});

it("#4146: opened for the marked devices, the heading takes the keyboard once the list is there, and only then", async () => {
  await mount(engine());
  expect(focusables.some((node) => node.focused > 0)).toBe(false);
  await act(() => tree!.unmount());
  const at = engine();
  at.holdNextRead();
  await mount(at, true);
  expect(focusables.some((node) => node.focused > 0)).toBe(false);
  await act(async () => at.releaseRead());
  expect(focusedNow()).toMatchObject({ id: "paired-devices-title" });
});
