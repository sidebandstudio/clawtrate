// "How to send" while a run ends or begins under it (#7273): the rules of its rows, then the real
// message box on a real engine.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { rowsInPlace, type SendRow, type SendRows } from "../src/send-menu.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

describe("#7273: the rows of the open menu", () => {
  /** What each row did, by its name and when it was drawn. */
  const did: string[] = [];
  const row = (id: SendRow["id"], label: string, when: string): SendRow => ({
    id,
    entry: { kind: "item", label, onSelect: () => did.push(`${label} ${when}`) },
  });
  const run = (when: string): SendRows => ({
    kind: "run",
    rows: [
      row("steer", "Tell it now", when),
      row("queue", "Send when it's done", when),
      row("new-task", "Start as new task", when),
    ],
  });
  const idle = (when: string): SendRows => ({
    kind: "idle",
    rows: [row("send", "Send", when), row("new-task", "Start as new task", when)],
  });
  /** Each row's name, `over` where it is, and what pressing it does. */
  const drawn = (opened: SendRows | null, now: SendRows) =>
    rowsInPlace(opened, now, () => did.push("closed")).map((entry) => {
      if (entry.kind !== "item") throw new Error("no such row");
      did.length = 0;
      entry.onSelect();
      return [entry.label, entry.over === true, did[0]];
    });

  it("#7273: while nothing changes, each row does what it does now", () => {
    expect(drawn(run("then"), run("now"))).toEqual([
      ["Tell it now", false, "Tell it now now"],
      ["Send when it's done", false, "Send when it's done now"],
      ["Start as new task", false, "Start as new task now"],
    ]);
  });

  it("#7273: a run that ends leaves every row in its place, and those for the run only close the menu", () => {
    expect(drawn(run("then"), idle("now"))).toEqual([
      ["Tell it now", true, "closed"],
      ["Send when it's done", true, "closed"],
      ["Start as new task", false, "Start as new task now"],
    ]);
  });

  it("#7273: a run that begins makes Send, as it was offered, over, and adds no row under the hand", () => {
    expect(drawn(idle("then"), { ...run("now"), rows: idle("now").rows })).toEqual([
      ["Send", true, "closed"],
      ["Start as new task", false, "Start as new task now"],
    ]);
    expect(drawn(idle("then"), run("now")).map(([label]) => label)).toEqual([
      "Send",
      "Start as new task",
    ]);
  });

  it("#7273: a row of the same name about another question or run is over", () => {
    const about = (id: string): SendRows => ({
      kind: "hold",
      rows: [{ ...row("hold", "Send answer", id), about: id }],
    });
    expect(drawn(about("q1"), about("q1"))).toEqual([["Send answer", false, "Send answer q1"]]);
    expect(drawn(about("q1"), about("q2"))).toEqual([["Send answer", true, "closed"]]);
  });

  it("#7273: a row that says something else now is over, and so is a new task no longer offered", () => {
    const asks = (label: string): SendRows => ({ kind: "hold", rows: [row("hold", label, "now")] });
    expect(drawn(asks("Send answer"), asks("Wait"))).toEqual([["Send answer", true, "closed"]]);
    const { rows } = run("now");
    expect(drawn(run("then"), { kind: "run", rows: rows.slice(0, 2) })[2]).toEqual([
      ...["Start as new task", true, "closed"],
    ]);
  });
});

/** Ada's empty chat in the real message box, with everything the window sent. */
async function box() {
  const asks = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" } as const;
  const { address } = await engine([[asks]]);
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  const real = bridgeFor(me);
  const sent: BridgeCommand["type"][] = [];
  const bridge = {
    ...real,
    invoke: (command: BridgeCommand) => {
      sent.push(command.type);
      return real.invoke(command);
    },
    send: (command: BridgeCommand) => {
      sent.push(command.type);
      return real.send(command);
    },
  } as ClawtrateBridge;
  const Here = () => {
    const state = useClawtrateState();
    const { gatewayId } = state.connection;
    return createElement(Composer, {
      bot: state.bots.find((each) => each.id === ada)!,
      gateway: `engine:${gatewayId}`,
      gatewayId,
      taskKey: key,
      transcript: state.transcripts[key],
      connected: true,
      notesHost: {} as HTMLElement,
      notices: [],
      needsYou: null,
      onReview: () => {},
      onNotice: () => {},
      onDismissNotice: () => {},
      onClearNotices: () => {},
      onAnnounce: () => {},
      focusRef: { current: null },
      limits: null,
      canAnswer: true,
    } satisfies ComponentProps<typeof Composer>);
  };
  const links = { gatewayId: null, tasks: [], open() {}, bot: () => null, engine: true };
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ThreadLinksContext.Provider, { value: links }, createElement(Here)),
      }),
    );
  });
  const byId = (id: string) => tree.root.findAllByProps({ "data-testid": id })[0]!;
  const rows = () =>
    tree.root.findAll(
      ({ type, props }) => type === "button" && String(props.role).startsWith("menuitem"),
    );
  const named = (name: string) =>
    tree.root.findAll(({ type, props }) => type === "button" && props["aria-label"] === name)[0];
  return {
    sent,
    rows,
    named,
    text: () => byId("composer-input").props.value,
    type: (value: string) =>
      act(() =>
        (byId("composer-input").props.onChange as (event: unknown) => void)({
          target: { value, selectionStart: value.length },
        }),
      ),
    open: (name?: string) =>
      act(() =>
        name === undefined
          ? (byId("send").props.onContextMenu as (event: unknown) => void)({ preventDefault() {} })
          : (named(name)!.props.onClick as () => void)(),
      ),
    press: (at: number) => act(async () => (rows()[at]!.props.onClick as () => void)()),
    /** A run that asks begins, from another window, or its question is answered there and it ends. */
    begins: () =>
      act(async () => {
        await me.apply({ type: "sendMessage", key, mode: "queue", attachmentIds: [], text: "Go." });
        await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "waiting");
      }),
    ends: () =>
      act(async () => {
        const [asked] = me.client.state.transcripts[key]!.questions;
        const answers = { [asked!.questions[0]!.id]: ["Fern"] };
        await me.apply({ type: "answerQuestion", key, questionId: asked!.id, answers });
        await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      }),
  };
}

describe("#7273: the message box with its menu open", () => {
  it("#7273: the bot's question goes with its run: what is pressed then sends nothing and keeps the words", async () => {
    const here = await box();
    await here.begins();
    await here.type("The one by");
    await here.open("How to send: Answer");
    const before = here.rows().length;
    expect(before).toBeGreaterThan(1);
    await here.ends();
    await waitUntil(() => here.named("How to send: Answer") === undefined, "the run over");
    expect(here.rows()).toHaveLength(before);
    expect(here.rows()[0]!.props["aria-disabled"]).toBe(true);
    here.sent.length = 0;
    await here.press(0);
    expect(here.rows()).toHaveLength(0);
    expect(here.text()).toBe("The one by");
    expect(here.sent).not.toContain("sendMessage");
    expect(here.sent).not.toContain("createTask");
  });

  it("#7273: a run begins under the menu: Send is over, and sends nothing into it", async () => {
    const here = await box();
    await here.type("The one by");
    await here.open();
    expect(here.rows()).toHaveLength(2);
    await here.begins();
    await waitUntil(() => here.rows()[0]?.props["aria-disabled"] === true, "Send over");
    expect(here.rows()).toHaveLength(2);
    here.sent.length = 0;
    await here.press(0);
    expect(here.rows()).toHaveLength(0);
    expect(here.text()).toBe("The one by");
    expect(here.sent).not.toContain("sendMessage");
  });
});
