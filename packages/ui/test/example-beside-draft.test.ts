// An example from Settings, for a chat whose message box holds a draft (#6670): the draft stays as it
// is, the box says so, and the example can go in a task of its own. The real composer on a real engine.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { Composer } from "../src/Composer.tsx";
import { TASK_WORDS } from "../src/connections/task-words.ts";
import { addLinkWords } from "../src/link-words.ts";
import { computerUseWords, tryMac } from "../src/settings/ComputerUsePage.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  storage,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

const DRAFT = "Check the red crate after lunch.";
const STAYS = "Your draft is still here.";
const NEW_TASK = "Use it in a new task";

/** Finch's main chat, its message box drawn; a task opened from it is drawn in its place. */
async function chat({ refuses = false } = {}) {
  const { address } = await engine([]);
  const me = await peer(address);
  const finch = await bot(me, "Finch");
  const main = await until(me.client, (state) =>
    state.tasksByBot[finch]?.find((task) => task.isMain),
  );
  const asked: BridgeCommand[] = [];
  const notices: string[] = [];
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      if (refuses && command.type === "newTask") throw new Error("The engine is busy.");
      return real.invoke(command);
    },
  } as ClawtrateBridge;
  const { gatewayId } = me.client.state.connection;
  let show!: (key: string) => void;
  let shown = main.key;
  const Here = () => {
    const state = useClawtrateState();
    const [key, setKey] = useState(main.key);
    show = setKey;
    shown = key;
    const box = createElement(Composer, {
      key,
      bot: state.bots.find((each) => each.id === finch)!,
      gateway: `engine:${gatewayId}`,
      gatewayId,
      taskKey: key,
      transcript: state.transcripts[key],
      connected: true,
      notesHost: {} as HTMLElement,
      notices: [],
      needsYou: null,
      onReview() {},
      onNotice: ({ title }: { title: string }) => notices.push(title),
      onDismissNotice() {},
      onClearNotices() {},
      onAnnounce() {},
      focusRef: { current: null },
      limits: null,
      canAnswer: true,
    });
    return createElement(OpenTaskContext.Provider, {
      value: (_botId: string, to: string) => setKey(to),
      children: box,
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Here) }));
  });
  const field = () => tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
  const button = (name: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || textOf(node) === name),
    )[0];
  return {
    ...{ main, notices },
    text: () => field().props.value,
    says: (words: string) =>
      tree.root.findAll((node) => typeof node.type === "string" && textOf(node).includes(words))
        .length > 0,
    type: (value: string) =>
      act(() =>
        (field().props.onChange as (event: unknown) => void)({
          target: { value, selectionStart: value.length },
        }),
      ),
    attach: (name: string) =>
      act(() => {
        const [input] = tree.root.findAll((node) => node.type === "input" && !!node.props.multiple);
        (input!.props.onChange as (event: unknown) => void)({
          target: { files: [new File(["crate"], name, { type: "text/plain" })], value: "" },
        });
      }),
    /** Each of the two pages hands its example to Finch's main chat. */
    example: (from: Entry) =>
      act(() => {
        if (from === "Try it") return tryMac(me.client.state, finch, () => {});
        addLinkWords({
          ...{ gatewayId: gatewayId!, taskKey: main.key },
          ...{ text: TASK_WORDS.otherAsk, onlyEmpty: true },
        });
      }),
    button,
    press: (name: string) =>
      act(async () => {
        const found = button(name);
        if (!found) throw new Error(`No button ${name}`);
        (found.props.onClick as () => void)();
      }),
    open: (key: string) => act(() => show(key)),
    shown: () => shown,
    tasks: () => me.client.state.tasksByBot[finch]!,
    wrote: () => asked.map(({ type }) => type).filter((type) => /task|message|mac/iu.test(type)),
  };
}

const EXAMPLES = {
  "Try it": computerUseWords.tryWords,
  "Looking for another app?": TASK_WORDS.otherAsk,
} as const;
type Entry = keyof typeof EXAMPLES;

for (const from of Object.keys(EXAMPLES) as Entry[]) {
  for (const held of ["words", "a file"] as const)
    it(`#6670: ${from} beside a draft of ${held} says the draft is still there, and puts the example in a new task on one press`, async () => {
      const here = await chat();
      if (held === "words") await here.type(DRAFT);
      else await here.attach("crate.txt");
      const intact = () => {
        expect(here.text()).toBe(held === "words" ? DRAFT : "");
        expect(here.says("crate.txt")).toBe(held === "a file");
      };
      await here.example(from);
      intact();
      expect(here.says(STAYS)).toBe(true);
      // Nothing is made until it is asked for, and once however often it is pressed.
      expect(here.wrote()).toEqual([]);
      expect(here.tasks()).toHaveLength(1);
      await act(async () => {
        const { onClick } = here.button(NEW_TASK)!.props as { onClick(): void };
        onClick();
        onClick();
      });
      await waitUntil(() => here.shown() !== here.main.key, "the new task");
      expect(here.text()).toBe(EXAMPLES[from]);
      expect(here.says("crate.txt")).toBe(false);
      expect(here.says(STAYS)).toBe(false);
      expect(here.wrote()).toEqual(["newTask"]);
      await waitUntil(() => here.tasks().length === 2, "the task in the list");
      await here.open(here.main.key);
      intact();
    });

  it(`#6670: ${from} fills an empty message box, and again leaves it as it is, with nothing to say`, async () => {
    const here = await chat();
    for (const _press of [1, 2]) {
      await here.example(from);
      expect(here.text()).toBe(EXAMPLES[from]);
      expect(here.says(STAYS)).toBe(false);
    }
    expect(here.wrote()).toEqual([]);
  });
}

it("#6670: what it says goes with Dismiss, and once the draft is gone, and the next draft is no longer told of it", async () => {
  const here = await chat();
  await here.type(DRAFT);
  await here.example("Try it");
  await here.press("Dismiss");
  expect(here.says(STAYS)).toBe(false);
  expect(here.text()).toBe(DRAFT);
  await here.example("Try it");
  expect(here.says(STAYS)).toBe(true);
  await here.type("");
  expect(here.says(STAYS)).toBe(false);
  await here.type("Another thought");
  expect(here.says(STAYS)).toBe(false);
  expect(here.wrote()).toEqual([]);
});

it("#6670: when the engine makes no new task, the draft and the way to try again stay", async () => {
  const here = await chat({ refuses: true });
  await here.type(DRAFT);
  await here.example("Try it");
  await here.press(NEW_TASK);
  await waitUntil(() => here.notices.length > 0, "why it didn't");
  expect(here.notices).toEqual(["Couldn't start a new task."]);
  expect([here.shown(), here.text()]).toEqual([here.main.key, DRAFT]);
  expect(here.says(STAYS)).toBe(true);
  expect(here.button(NEW_TASK)!.props["aria-disabled"]).not.toBe(true);
});
