// The real app surface and session. The frame holds the words and reports only the edited flag.
import type { AppSummary, BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AppSurface } from "../src/apps/AppSurface.tsx";
import { openAlready } from "../src/apps/open-apps.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

vi.mock("../src/work/InteractivePage.tsx", () => ({
  PageSurface({ source, onEdited }: { source: string; onEdited: (edited: boolean) => void }) {
    const [words, setWords] = useState("");
    return createElement("input", {
      value: words,
      name: source,
      onChange({ target }: { target: { value: string } }) {
        setWords(target.value);
        onEdited(!!target.value);
      },
    });
  },
}));
vi.mock("../src/bots/Dialog.tsx", () => ({
  Confirm: (props: object) => createElement("section", props),
}));

setUpRailWorld();
let serial = 0;
let tree: ReturnType<typeof create> | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
  vi.useRealTimers();
});

async function open(write?: Promise<void>) {
  const id = `garden-${++serial}`;
  const state = {
    connection: { gatewayId: "home", status: "connected", target: 1 },
    apps: [{ id, changed: 0 }],
  };
  let read = async () => {};
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    async invoke(command: BridgeCommand) {
      if (command.type === "readAppSource") {
        await read();
        return { source: `v${command.n}`, collections: [] };
      }
      if (command.type === "readApp") return {};
      if (command.type === "writeApp") {
        await write;
        return { outcome: "taken" };
      }
      return { records: [], removed: [], next: null, changed: 0 };
    },
  } as unknown as ClawtrateBridge;
  const show = (version: number, resting = false) =>
    act(async () => {
      const app = { id, name: "Garden", version } as AppSummary;
      const node = createElement(BridgeProvider, {
        bridge,
        children: createElement(AppSurface, { app, resting }),
      });
      if (tree) tree.update(node);
      else tree = create(node);
    });
  await show(1);
  const field = () => tree!.root.findAll(({ type }) => type === "input")[0]!;
  const button = (name: string) =>
    tree!.root.findAll(({ type, props }) => type === "button" && props.children === name)[0];
  const confirm = () => tree!.root.findAll(({ type }) => type === "section")[0];
  return {
    show,
    id,
    field,
    button,
    confirm,
    type: (text: string) =>
      act(async () =>
        (field().props.onChange as (event: object) => void)({ target: { value: text } }),
      ),
    press: (name: string) => act(async () => (button(name)!.props.onClick as () => void)()),
    answer: (yes: boolean) =>
      act(async () => (confirm()!.props[yes ? "onAction" : "onCancel"] as () => void)()),
    readWith: (next: () => Promise<void>) => {
      read = next;
    },
  };
}

it("#7316: a new design leaves the form in place until the person switches or finishes", async () => {
  const app = await open();
  await app.type("tomatoes");
  await app.show(2);
  expect(app.field().props).toMatchObject({ name: "v1", value: "tomatoes" });
  expect(app.confirm()).toBeUndefined();
  await app.press("Switch design");
  expect(app.confirm()?.props.text).toBe("Switching will discard your unsaved changes.");
  await app.answer(false);
  expect(app.field().props.value).toBe("tomatoes");
  await app.show(3);
  await app.press("Switch design");
  await app.answer(true);
  expect(app.field().props).toMatchObject({ name: "v3", value: "" });
  await app.show(4);
  expect(app.field().props.name).toBe("v4");
});

it("#7316: typing during a read protects the form through a failed load and a retry", async () => {
  const app = await open();
  let finish = () => {};
  app.readWith(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  await app.show(2);
  await app.type("beans");
  await act(async () => finish());
  expect(app.field().props).toMatchObject({ name: "v1", value: "beans" });
  app.readWith(async () => {
    throw new Error("Unavailable");
  });
  await app.show(3);
  expect(app.button("Switch design")).toBeUndefined();
  expect(app.field().props.value).toBe("beans");
  app.readWith(async () => {});
  await app.press("Try again");
  expect(app.field().props.name).toBe("v1");
  await app.type("");
  expect(app.field().props.name).toBe("v3");
  expect(app.button("Switch design")).toBeUndefined();
});

it("#7594: a connected app shows entries waiting for confirmation until the computer accepts them", async () => {
  let accept = () => {};
  const reply = new Promise<void>((done) => {
    accept = done;
  });
  const app = await open(reply);
  const session = openAlready("home", app.id, 1)!.session;
  const page = session.open(() => {});
  const add = (n: number) =>
    act(() => {
      page.receive({
        appWrite: { n, ops: [{ op: "add", collection: "plants", values: { count: n } }] },
      });
    });
  const line = () => tree!.root.findAllByProps({ role: "status" })[0]?.props.children;
  vi.useFakeTimers();
  await add(1);
  expect(session.state).toMatchObject({ connected: true, pending: 1, unsaved: 0 });
  expect(line()).toBeUndefined();
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  expect(line()).toBe("1 entry waiting for confirmation");
  await add(2);
  expect(line()).toBe("2 entries waiting for confirmation");
  expect(app.button("Discard")).toBeUndefined();
  expect(app.button("Try again")).toBeUndefined();
  await act(async () => accept());
  expect(session.state.pending).toBe(0);
  expect(line()).toBeUndefined();
  page.close();
});
