// The notice of another device that joined as this person (#3617): it stays until it is closed or the
// device is gone, one at a time, and its Remove asks first. Every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type JoinedNotice,
  type PairedDeviceChange,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RailNotice } from "../src/RailActions.tsx";

type Instance = {
  props: { children?: unknown; onClick?: () => void };
  children: (Instance | string)[];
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
let bridge: ClawtrateBridge;
let state: ClawtrateState;
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
const { useJoinedDevice } = await import("../src/settings/JoinedDevice.tsx");
const { PEOPLE_WORDS, shownDevice } = await import("../src/settings/people-words.ts");
const { PAIRED_WORDS } = await import("../src/setup/paired-device-words.ts");

const PHONE: JoinedNotice = {
  ...{ id: "joined-1", name: "iPhone", computer: "Studio" },
  by: { name: "Noor" },
};
const TABLET: JoinedNotice = { ...PHONE, id: "joined-2", name: "Tablet", by: { you: true } };

const textOf = (at: Instance | string): string =>
  typeof at === "string" ? at : at.children.map(textOf).join("");

/** The notice in the shell, on a host that has `waiting` to say, one after the other. */
async function shell(...waiting: JoinedNotice[]) {
  const sent: BridgeCommand[] = [];
  const told: RailNotice[] = [];
  const announced: string[] = [];
  let answer!: (change: PairedDeviceChange) => void;
  const next = () => {
    const { deviceJoined: _, ...rest } = state;
    state = waiting[0] ? { ...rest, deviceJoined: waiting[0] } : rest;
  };
  state = initialState;
  next();
  bridge = {
    send: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "dismissDeviceJoined")
        waiting = waiting.filter(({ id }) => id !== command.id);
      next();
    },
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return new Promise((resolve) => (answer = resolve));
    },
  } as unknown as ClawtrateBridge;
  const Shell = () => {
    const joined = useJoinedDevice(
      (notice) => told.push(notice),
      (text) => announced.push(text),
    );
    return createElement("main", { "data-asking": joined.asking }, joined.notice, joined.question);
  };
  let view!: Renderer;
  onTestFinished(() => act(() => view.unmount()));
  const draw = () =>
    act(async () => {
      if (view) view.update(createElement(Shell));
      else view = create(createElement(Shell));
    });
  await draw();
  const under = (testId: string) => view.root.findAllByProps({ "data-testid": testId })[0];
  return {
    ...{ sent, told, announced, draw },
    notice: () => {
      const [words] = under("rail-notice")?.findAllByType("span") ?? [];
      return words === undefined ? null : textOf(words);
    },
    question: () => under("joined-remove-confirm"),
    press: async (label: string, where: "rail-notice" | "joined-remove-confirm") => {
      const button = under(where)!
        .findAllByType("button")
        .find((each) => textOf(each) === label || label === "Dismiss")!;
      const pressed =
        label === "Dismiss"
          ? under(where)!.findAllByProps({ "aria-label": "Dismiss notice" })[0]!
          : button;
      await act(async () => pressed.props.onClick!());
      await draw();
    },
    answer: async (change: PairedDeviceChange) => {
      await act(async () => answer(change));
      await draw();
    },
    /** The device was removed somewhere else: the host has it no more. */
    gone: async (id: string) => {
      waiting = waiting.filter((each) => each.id !== id);
      next();
      await draw();
    },
  };
}

it("#3617: another device that joined stays said until it is closed, and closing one leaves the next to say", async () => {
  const { sent, announced, draw, notice, press } = await shell(PHONE, TABLET);
  const phone = "A new device joined as you: iPhone.Noor made its code.";
  expect(notice()).toBe(phone);
  await draw();
  await draw();
  expect(notice()).toBe(phone);
  expect(sent).toEqual([]);
  expect(announced).toEqual(["A new device joined as you: iPhone. Noor made its code."]);
  await press("Dismiss", "rail-notice");
  expect(sent).toEqual([{ type: "dismissDeviceJoined", id: "joined-1" }]);
  expect(notice()).toBe("A new device joined as you: Tablet.You made its code.");
  expect(announced).toHaveLength(2);
  await press("Dismiss", "rail-notice");
  expect(notice()).toBeNull();
});

it("#3617: Remove on it asks what Paired devices asks, and only a yes removes the device", async () => {
  const { sent, told, notice, question, press, answer } = await shell(PHONE, TABLET);
  await press("Remove", "rail-notice");
  const asks = () => textOf(question()!);
  expect(asks()).toContain(PAIRED_WORDS.removeTitle("iPhone"));
  expect(asks()).toContain(PAIRED_WORDS.removeLine("iPhone", "iPhone", "Studio"));
  expect(notice()).toContain("iPhone");
  await press("Cancel", "joined-remove-confirm");
  expect(question()).toBeUndefined();
  expect(notice()).toContain("iPhone");
  expect(sent).toEqual([]);

  await press("Remove", "rail-notice");
  await press("Remove", "joined-remove-confirm");
  const remove = { type: "removeDeviceJoined", id: "joined-1" };
  expect(sent).toEqual([remove]);
  await answer({ kind: "unknown" });
  expect(asks()).toContain("Couldn't remove iPhone. It may still be connected. Press Try again.");
  expect(told).toEqual([]);
  await press("Try again", "joined-remove-confirm");
  expect(sent).toEqual([remove, remove]);
  await answer({ kind: "done" });
  expect(told).toEqual([{ text: "Removed iPhone", tone: "info" }]);
  expect(question()).toBeUndefined();
  expect(notice()).toContain("Tablet");
});

it("#3617: a device removed somewhere else takes its notice and its question along", async () => {
  const { notice, question, press, gone } = await shell(PHONE, TABLET);
  await press("Remove", "rail-notice");
  expect(question()).toBeDefined();
  await gone("joined-1");
  expect(question()).toBeUndefined();
  expect(notice()).toContain("Tablet");
  await gone("joined-2");
  expect(notice()).toBeNull();
});

it("#3617: the name a device gave itself is cut, stays one line and ends no sentence, and who made the code stands whole", async () => {
  expect(shownDevice("Noor's iPhone 15.5")).toBe("Noor's iPhone 15.5");
  expect(shownDevice("iPhone. You made its code.")).toBe("iPhone You made its code");
  expect(shownDevice("  Phone\n\u202eTablet\u2028two ")).toBe("Phone Tablet two");
  expect(shownDevice(`a${"\u0301".repeat(9)}b`)).toBe("a\u0301\u0301b");
  expect(shownDevice("...")).toBe("...");
  const long = "W".repeat(60);
  expect(shownDevice(long)).toBe(`${"W".repeat(32)}…`);
  // A picture made of several characters is never cut in two.
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
  expect(shownDevice(family.repeat(33))).toBe(`${family.repeat(32)}…`);
  const { notice } = await shell({ ...PHONE, name: long });
  expect(notice()).toBe(`A new device joined as you: ${"W".repeat(32)}…Noor made its code.`);
});

it("#3617: a code made by the owner, who gave no name, is said to be the owner's", () => {
  expect(PEOPLE_WORDS.madeCode({})).toBe("The owner made its code.");
});
