// The real app surface and session. The frame holds the words and reports only the edited flag.
import {
  initialState,
  type AppRecord,
  type AppSummary,
  type BridgeCommand,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AppSurface } from "../src/apps/AppSurface.tsx";
import { openAlready } from "../src/apps/open-apps.ts";
import { AppsView } from "../src/apps/AppsView.tsx";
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
  vi.unstubAllGlobals();
});

async function open(write?: Promise<void>) {
  const id = `garden-${++serial}`;
  let state = {
    connection: {
      gatewayId: "home" as string | null,
      status: "connected",
      target: 1,
      pairingId: "first" as string | undefined,
    },
    apps: [{ id, changed: 0 }],
  };
  const saved: AppRecord[] = [];
  const listeners = new Set<(next: typeof state) => void>();
  let read = async () => {};
  const bridge = {
    getState: () => state,
    subscribe(listener: (next: typeof state) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async invoke(command: BridgeCommand) {
      if (command.type === "readAppSource") {
        await read();
        return { source: `v${command.n}`, collections: [] };
      }
      if (command.type === "readApp") return {};
      if (command.type === "writeApp") {
        await write;
        const person = { kind: "person", you: true } as const;
        for (const op of command.ops) {
          if (op.op !== "add") throw new Error("Expected an addition");
          const at = saved.length + 1;
          saved.push({
            id: op.id,
            collection: op.collection,
            values: op.values,
            revision: 1,
            createdAt: at,
            updatedAt: at,
            createdBy: person,
            updatedBy: person,
          });
        }
        return { outcome: "taken" };
      }
      if (command.type === "readAppChanges")
        return { records: saved.slice(command.after), removed: [], changed: saved.length };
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
    connect: (status: string, gatewayId: string | null, pairingId?: string) =>
      act(async () => {
        state = { ...state, connection: { status, gatewayId, pairingId, target: 1 } };
        for (const listener of listeners) listener(state);
      }),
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

it("a drawn form survives a drop and retry until a different pairing connects", async () => {
  const app = await open();
  await app.type("beans");
  const read = vi.fn(async () => {});
  app.readWith(read);
  await app.connect("reconnecting", null, "first");
  expect(app.field().props.value).toBe("beans");
  await app.connect("disconnected", null);
  await app.connect("connecting", "home");
  await app.connect("connected", "home");
  expect(app.field().props.value).toBe("beans");
  await app.connect("connected", "home", "first");
  expect(app.field().props.value).toBe("beans");
  await app.connect("connecting", null, "next");
  expect(app.field().props.value).toBe("beans");
  expect(read).not.toHaveBeenCalled();
  await app.connect("connected", "home", "next");
  expect(read).toHaveBeenCalledOnce();
  expect(app.field().props).toMatchObject({ name: "v1", value: "" });
});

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
  const session = openAlready("home", app.id, 1, "first")!.session;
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

// The words live only in the frame above. A new frame with the same source starts empty.
async function library() {
  vi.stubGlobal("document", { getElementById: () => null });
  const connection = {
    ...initialState.connection,
    gatewayId: `library-${++serial}`,
    status: "connected" as const,
    target: 1,
  };
  let apps = ["A", "B", "C", "D"].map((id): AppSummary => ({
    id,
    name: id,
    botId: "pip",
    icon: "book",
    tint: "green",
    saved: true,
    taskId: null,
    pinnedAt: null,
    openedAt: null,
    version: 1,
    proposed: null,
    changed: 0,
    updatedAt: 0,
  }));
  let level = "change";
  const state = () => ({ ...initialState, connection, apps });
  const bridge = {
    getState: state,
    subscribe: () => () => {},
    async invoke(command: BridgeCommand) {
      if (command.type === "readAppSource")
        return { source: command.appId + command.n, collections: [] };
      if (command.type === "readApp") return { access: [{ botId: "other", level }] };
      return { records: [], removed: [], next: null, changed: 0 };
    },
  } as unknown as ClawtrateBridge;
  const none = () => {};
  const visit = (app: string) =>
    act(async () => {
      const children = createElement(AppsView, {
        state: state(),
        nav: { app, chat: false },
        onNav: none,
        onClose: none,
        onChat: none,
        onCloseChat: none,
        onMade: none,
        interactive: true,
        narrow: false,
        phone: false,
        openBot: null,
        strip: null,
        request: null,
        onRequest: none,
      });
      const node = createElement(BridgeProvider, { bridge, children });
      if (tree) tree.update(node);
      else tree = create(node);
    });
  const fields = () => tree!.root.findAll(({ type }) => type === "input");
  const field = () => fields().find(({ props }) => props.name === "A1");
  const type = (value: string) =>
    act(async () => (field()!.props.onChange as (event: object) => void)({ target: { value } }));
  await visit("A");
  await type("beans");
  await visit("B");
  return {
    visit,
    type,
    field,
    sources: () => fields().map(({ props }) => props.name),
    change(what: "design" | "deletion" | "access") {
      if (what === "access") level = "read";
      apps = apps
        .filter(({ id }) => what !== "deletion" || id !== "A")
        .map((app) =>
          app.id === "A" ? { ...app, updatedAt: 1, version: what === "design" ? 2 : 1 } : app,
        );
      return visit("B");
    },
  };
}

it("#7861: an unfinished form stays alongside two recent apps until its field is cleared", async () => {
  const apps = await library();
  await apps.visit("C");
  await apps.visit("D");
  expect(apps.sources()).toEqual(["A1", "C1", "D1"]);
  await apps.visit("A");
  expect(apps.field()?.props.value).toBe("beans");
  await apps.type("");
  expect(apps.sources()).toEqual(["A1", "D1"]);
  await apps.visit("B");
  await apps.visit("C");
  expect(apps.sources()).toEqual(["B1", "C1"]);
});

it("#7861: a design chosen elsewhere waits for the person to finish the hidden form", async () => {
  const apps = await library();
  await apps.change("design");
  await apps.visit("C");
  await apps.visit("D");
  await apps.visit("A");
  expect(apps.field()?.props.value).toBe("beans");
  expect(
    tree!.root.findAll(
      ({ type, props }) => type === "button" && props.children === "Switch design",
    ),
  ).toHaveLength(1);
  await apps.type("");
  expect(apps.sources()).toEqual(["A2", "D1"]);
});

it.each(["deletion", "access"] as const)(
  "#7861: a hidden form closes on %s changes even with words in it",
  async (what) => {
    const apps = await library();
    expect(apps.field()?.props.value).toBe("beans");
    await apps.change(what);
    expect(apps.sources()).toEqual(["B1"]);
  },
);
