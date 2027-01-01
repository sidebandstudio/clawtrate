// The bot a half-written message goes to (#4324), through the real composer on a real engine: chosen
// in Ada's task, it is still the one the words go to after the person left and came back.
import { createElement, type ComponentProps } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { reviewOf, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer, type Notice } from "../src/Composer.tsx";
import { ENTRY, entryValue, keptEntry, letGoTyped, readDraft } from "../src/kept-drafts.ts";
import { waitingSends } from "../src/kept-sends.ts";
import { useLeftWords } from "../src/left-words.ts";
import { unsentOf } from "../src/unsent-message.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { setReadingAsk } from "../src/work/reading-ask.ts";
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
// Its names can be read one by one, as a browser's can.
beforeAll(() => {
  Object.defineProperties(localStorage, {
    length: { get: () => storage.size },
    key: { value: (at: number) => [...storage.keys()][at] ?? null },
  });
});

const WORDS = "Check the soil numbers for bed 3.";
type Sent = Extract<BridgeCommand, { type: "sendMessage" }>;
type Field = {
  value: string;
  "aria-label": string;
  onChange(event: unknown): void;
  onKeyDown(event: unknown): void;
};

type Script = Parameters<typeof engine>[0][number];

async function adaAndBo(first: Script = [{ type: "say", pieces: ["Hello."] }]) {
  const { address } = await engine([first]);
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const bo = await bot(me, "Bo");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return { me, ada, bo, key };
}

/** On an engine, as the shell tells the composer: a queued message has Edit there. */
const ON_ENGINE = { gatewayId: null, tasks: [], open() {}, bot: () => null, engine: true };

/** Ada's task's composer, drawn anew each time it is opened; `sends` answers its sends instead. */
function composerOf(
  { me, ada, key, appId }: { me: Peer; ada: string; key: string; appId?: string },
  sends?: (command: Sent) => Promise<unknown>,
) {
  const real = bridgeFor(me);
  const sent: Sent[] = [];
  const notices: Omit<Notice, "id">[] = [];
  const bridge = {
    ...real,
    invoke: (command: BridgeCommand) => {
      if (command.type !== "sendMessage") return real.invoke(command);
      sent.push(command);
      return sends ? sends(command) : real.invoke(command);
    },
  } as ClawtrateBridge;
  const Here = () => {
    const state = useClawtrateState();
    const composer = createElement(Composer, {
      bot: state.bots.find((each) => each.id === ada)!,
      gateway: `engine:${state.connection.gatewayId}`,
      gatewayId: state.connection.gatewayId,
      taskKey: key,
      appId,
      transcript: state.transcripts[key],
      connected: true,
      notesHost: {} as HTMLElement,
      notices: [],
      needsYou: null,
      onReview: () => {},
      onNotice: (notice) => void notices.push(notice),
      onDismissNotice: () => {},
      onClearNotices: () => {},
      onAnnounce: () => {},
      focusRef: { current: null },
      limits: null,
      canAnswer: true,
    } satisfies ComponentProps<typeof Composer>);
    return createElement(ThreadLinksContext.Provider, { value: ON_ENGINE }, composer);
  };
  let tree: Renderer;
  const field = () => tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
  const props = () => field().props as unknown as Field;
  return {
    sent,
    notices,
    text: () => props().value,
    /** The bot named on the chip, or null with none. */
    chip: () => {
      const chip = tree.root.findAllByProps({ "data-testid": "hand-to-chip" })[0];
      return chip ? chip.findAll((node) => node.type === "b")[0]!.props.children : null;
    },
    open: () =>
      act(() => {
        tree = create(createElement(BridgeProvider, { bridge, children: createElement(Here) }));
      }),
    leave: () => act(() => tree.unmount()),
    type: (value: string) =>
      act(() => props().onChange({ target: { value, selectionStart: value.length } })),
    press: (key: string, more = {}) =>
      act(async () => {
        const at = { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} };
        const event = { key, preventDefault() {}, stopPropagation() {}, currentTarget: at };
        props().onKeyDown({ ...event, nativeEvent: { isComposing: false }, ...more });
      }),
    /** Edit on a queued message above the box. */
    edit: () =>
      tree.root.findAll((node) => node.type === "button" && node.props.children === "Edit")[0],
    /** Cancel on the line above the box while that message is edited. */
    cancel: () => {
      const line = tree.root.findAllByProps({ "data-testid": "editing-waiting" })[0]!;
      const cancel = line.findAll((node) => node.type === "button")[0]!;
      return act(async () => (cancel.props.onClick as () => void)());
    },
    menu: () => tree.root.findAllByProps({ role: "menuitem" }),
    async choose(query: string) {
      await this.type(query);
      const row = () => tree.root.findAllByProps({ "data-name": query.slice(1) })[0];
      await waitUntil(() => row() !== undefined, `${query} in the list`);
      await act(() => (row()!.props.onClick as () => void)());
    },
    waiting: () =>
      tree.root.findAll(
        (node) =>
          node.type === "span" &&
          textOf(node) === "These words come from two drafts. Choose who gets them.",
      ).length,
    async chooseBot(name = "Bo", before = "") {
      await this.type(`${before}@${name}`);
      const row = () => tree.root.findAllByProps({ "data-name": name })[0];
      await waitUntil(() => row() !== undefined, `${name} in the @ list`);
      await act(() => (row()!.props.onClick as () => void)());
    },
    chooseBo() {
      return this.choose("@Bo");
    },
    skill: () => tree.root.findAllByProps({ "data-testid": "token-chip" })[0]?.props["data-kind"],
    openSendMenu: () =>
      act(() => {
        const send = tree.root.findAllByProps({ "data-testid": "send" })[0]!;
        (send.props.onContextMenu as (event: unknown) => void)({ preventDefault() {} });
      }),
  };
}

describe("the bot a half-written message goes to (#4324)", () => {
  it("#8350: a message with no bot chosen here stays in this chat when another window chooses Bo", async () => {
    const world = await adaAndBo();
    const box = composerOf(world);
    await box.open();
    expect(box.chip()).toBeNull();
    const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    storage.set(ENTRY + home, entryValue("Water the roses", null));
    storage.set(
      `clawtrate.draft-hand-to.${home}`,
      JSON.stringify({ botId: world.bo, name: "Bo", insert: "@Bo" }),
    );
    await box.type(WORDS);
    expect([box.chip(), box.waiting()]).toEqual([null, 0]);
    expect(keptEntry(home).words).toBe(`Water the roses\n${WORDS}`);
    expect(storage.get(`clawtrate.draft-hand-to.${home}`)).toBe("null");
    await box.press("Enter");
    await box.leave();
    expect(box.sent).toMatchObject([{ text: WORDS }]);
    expect(box.sent[0]).not.toHaveProperty("handTo");
    expect(keptEntry(home).words).toBe("Water the roses");
    letGoTyped(home);
    await box.open();
    expect([box.text(), box.chip(), box.waiting()]).toEqual(["Water the roses", null, 1]);
    await box.leave();
  });

  it("#8350: clearing a mixed draft releases the next message while the other copy still waits", async () => {
    const world = await adaAndBo();
    const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    storage.set(ENTRY + home, entryValue("Water\nPick", null));
    storage.set(`clawtrate.draft-hand-to.${home}`, "null");
    const box = composerOf(world, async () => ({}));
    await box.open();
    expect(box.waiting()).toBe(1);
    storage.set(ENTRY + home, entryValue("Water now\nPick", null));
    await box.type("");
    const waiting = box.waiting();
    await box.type("Next");
    await box.press("Enter");
    await box.leave();
    expect([waiting, box.sent.map((send) => send.text)]).toEqual([0, ["Next"]]);
    expect(storage.get(`clawtrate.draft-hand-to.${home}`)).toBe("null");
  });

  it.each(["Ada", "Bo"])(
    "#7343: words kept by two versions wait through editing and reopening until @ chooses %s",
    async (name) => {
      const world = await adaAndBo();
      const key = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
      storage.set(`clawtrate.draft-entry.${key}`, entryValue(WORDS, null));
      storage.set(`clawtrate.draft.${key}`, "Check the roses.");
      storage.set(
        `clawtrate.draft-hand-to.${key}`,
        JSON.stringify({
          botId: world.bo,
          name: "Bo",
          insert: "@Bo",
        }),
      );
      const box = composerOf(world, async () => ({}));
      await box.open();
      const both = `${WORDS}\nCheck the roses.`;
      expect([box.text(), box.chip(), box.waiting()]).toEqual([both, null, 1]);
      await box.press("Enter");
      expect(box.sent).toEqual([]);
      await box.type(both + " Today.");
      expect(storage.has(`clawtrate.draft.${key}`)).toBe(false);
      expect(storage.get(`clawtrate.draft-hand-to.${key}`)).toBe("null");
      await box.leave();
      await box.open();
      expect([box.text(), box.chip(), box.waiting()]).toEqual([both + " Today.", null, 1]);
      await box.press("Enter", { altKey: true });
      expect(box.sent).toEqual([]);
      await box.chooseBot(name, box.text() + " ");
      expect(box.waiting()).toBe(0);
      expect(box.sent).toEqual([]);
      await box.press("Enter");
      expect(box.sent).toHaveLength(1);
      expect(box.sent[0]!.text.trim()).toBe(both + " Today.");
      expect(box.sent[0]!.handTo).toBe(name === "Bo" ? world.bo : undefined);
      expect(storage.has(`clawtrate.draft-hand-to.${key}`)).toBe(false);
      await box.leave();
    },
  );

  it("#7343: an ordinary upgrade with just an earlier draft keeps its chosen bot", async () => {
    const world = await adaAndBo();
    const key = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    storage.set(`clawtrate.draft.${key}`, WORDS);
    storage.set(
      `clawtrate.draft-hand-to.${key}`,
      JSON.stringify({
        botId: world.bo,
        name: "Bo",
        insert: "@Bo",
      }),
    );
    const box = composerOf(world, async () => ({}));
    await box.open();
    expect([box.text(), box.chip(), box.waiting()]).toEqual([WORDS, "Bo", 0]);
    await box.press("Enter");
    expect(box.sent).toMatchObject([{ text: WORDS, handTo: world.bo }]);
    await box.leave();
  });

  it("#4324: leaving the task and coming back keeps the chosen bot with the words, and Enter sends to it", async () => {
    const world = await adaAndBo();
    const box = composerOf(world);
    await box.open();
    await box.chooseBot();
    await box.type(WORDS);
    await box.leave();
    await box.open();
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.press("Enter");
    expect(box.sent).toMatchObject([{ text: WORDS, handTo: world.bo }]);
    await until(world.me.client, (state) =>
      state.transcripts[world.key]?.items.find((item) => item.handedTo?.botId === world.bo),
    );
    expect([box.chip(), box.text()]).toEqual([null, ""]);
    await box.leave();
    await box.open();
    expect([box.chip(), box.text()]).toEqual([null, ""]);
    await box.leave();
  });

  it("#7345: a refusal after leaving the deleted chat offers the returned words just once", async () => {
    const world = await adaAndBo();
    const { me, key } = world;
    let refuse!: (error: Error) => void;
    const box = composerOf(world, () => new Promise((_, reject) => (refuse = reject)));
    await box.open();
    await box.type(WORDS);
    await box.press("Enter");
    expect(box.text()).toBe("");
    await box.leave();
    await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
    const bridge = bridgeFor(me);
    let left!: ReturnType<typeof useLeftWords>;
    function Window() {
      left = useLeftWords(me.client.state, bridge, undefined);
      return null;
    }
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(Window));
    });
    expect(left.notice).toBeNull();
    await act(async () => refuse(new Error("This chat was deleted.")));
    await waitUntil(() => left.notice !== null, "returned words");
    await act(() => left.notice!.action!.onSelect());
    expect(unsentOf(left.open!).text).toBe(WORDS);
    await act(() => left.close());
    expect(left.notice).toBeNull();
    await act(() => tree.unmount());
  });

  it("#7345: Show and a reload keep the refused words beside a second window's newer draft", async () => {
    const world = await adaAndBo();
    const { me, key } = world;
    const home = `engine:${me.client.state.connection.gatewayId}|${key}`;
    let refuse!: (error: Error) => void;
    const box = composerOf(world, () => new Promise((_, reject) => (refuse = reject)));
    await box.open();
    await box.type(WORDS);
    await box.press("Enter");
    await box.leave();
    const bridge = bridgeFor(me);
    let left!: ReturnType<typeof useLeftWords>;
    function Window() {
      left = useLeftWords(me.client.state, bridge, undefined);
      return null;
    }
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(Window));
    });
    // The other window writes through the shared storage, leaving this one's empty box in memory.
    storage.set(ENTRY + home, entryValue("Check the rain gauge.", null));
    await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
    await act(async () => refuse(new Error("This chat was deleted.")));
    await waitUntil(() => left.notice !== null, "returned words");
    await act(() => left.notice!.action!.onSelect());
    const both = `${WORDS}\nCheck the rain gauge.`;
    expect(unsentOf(left.open!).text).toBe(both);
    await act(() => tree.unmount());
    letGoTyped(home);
    expect(readDraft(home)).toBe(both);
  });

  it("#7345: an ordinary refusal in a live chat also keeps what another window typed", async () => {
    const world = await adaAndBo();
    const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    let refuse!: (error: Error) => void;
    const box = composerOf(world, () => new Promise((_, reject) => (refuse = reject)));
    await box.open();
    await box.type(WORDS);
    await box.press("Enter");
    storage.set(ENTRY + home, entryValue("Check the rain gauge.", null));
    await act(async () => refuse(new Error("Not now.")));
    expect(box.text()).toBe(`${WORDS}\nCheck the rain gauge.`);
    expect(keptEntry(home)).toEqual({ words: box.text(), answers: null });
    await box.leave();
  });

  it.each(["answer", "other bot"])(
    "#7345: a refusal stays separate from another window's %s",
    async (kind) => {
      const world = await adaAndBo();
      const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
      let refuse!: (error: Error) => void;
      const box = composerOf(world, () => new Promise((_, reject) => (refuse = reject)));
      await box.open();
      await box.type(WORDS);
      await box.press("Enter");
      await box.leave();
      const answers = kind === "answer" ? "rain" : null;
      storage.set(ENTRY + home, entryValue("Two inches.", answers));
      if (!answers)
        storage.set(
          `clawtrate.draft-hand-to.${home}`,
          JSON.stringify({ botId: world.bo, name: "Bo", insert: "@Bo" }),
        );
      await act(async () => refuse(new Error("Not now.")));
      expect(keptEntry(home)).toEqual({ words: "Two inches.", answers });
      expect(waitingSends([home]).map(({ send }) => send.text)).toEqual([WORDS]);
    },
  );

  it("#4324: a send refused after the person left brings the words back with their bot", async () => {
    let refuse!: (error: Error) => void;
    const box = composerOf(await adaAndBo(), () => new Promise((_, reject) => (refuse = reject)));
    await box.open();
    await box.chooseBot();
    await box.type(WORDS);
    await box.press("Enter");
    expect([box.chip(), box.text()]).toEqual([null, ""]);
    await box.leave();
    await act(async () => refuse(new Error("Bo was removed.")));
    await box.open();
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.leave();
  });

  it("#4324: a send refused while the next message is typed for the task's own bot stays out of it, and is back with its bot once the box is free", async () => {
    let refuse!: (error: Error) => void;
    const box = composerOf(await adaAndBo(), () => new Promise((_, reject) => (refuse = reject)));
    await box.open();
    await box.chooseBot();
    await box.type(WORDS);
    await box.press("Enter");
    await box.type("Thanks.");
    await act(async () => refuse(new Error("Not now.")));
    expect([box.chip(), box.text()]).toEqual([null, "Thanks."]);
    // Also when the task was left and opened again meanwhile.
    await box.leave();
    await box.open();
    expect([box.chip(), box.text()]).toEqual([null, "Thanks."]);
    expect(box.notices).toEqual([]);
    await box.type("");
    await waitUntil(() => box.text() !== "", "the message in the box");
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    expect(box.notices).toMatchObject([{ title: "Couldn't send this message.", back: true }]);
    await box.leave();
  });

  async function queued() {
    // Ada's run waits on the person, so the next message to her is queued.
    const world = await adaAndBo([
      { type: "ask", id: "q", kind: "question", prompt: "Which bed?" },
    ]);
    const { me, key } = world;
    const send = (text: string) =>
      me.apply({ type: "sendMessage", key, mode: "queue", attachmentIds: [], text });
    await send("Water the beds.");
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "waiting");
    await send("Then the pots.");
    const box = composerOf(world);
    await box.open();
    return { world, box };
  }

  it("#8350: Edit keeps a queued message separate from another window's words for Bo", async () => {
    const { world, box } = await queued();
    const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    storage.set(ENTRY + home, entryValue(WORDS, null));
    storage.set(
      `clawtrate.draft-hand-to.${home}`,
      JSON.stringify({ botId: world.bo, name: "Bo", insert: "@Bo" }),
    );
    await waitUntil(() => box.edit() !== undefined, "the queued message");
    await act(async () => (box.edit()!.props.onClick as () => void)());
    await waitUntil(() => box.text().includes("Then the pots."), "its words back");
    // The other window's are set aside whole, with their bot (#6500).
    expect([box.chip(), box.text(), keptEntry(home).words]).toEqual([
      null,
      "Then the pots.",
      "Then the pots.",
    ]);
    expect(keptEntry(`${home}|aside-0`).words).toBe(WORDS);
    // This box is as it was before Edit, and the other window's words are kept for their bot.
    await box.cancel();
    expect([box.chip(), box.text(), keptEntry(home).words]).toEqual([null, "", WORDS]);
    await box.leave();
    await box.open();
    expect([box.chip(), box.text(), keptEntry(home).words]).toEqual(["Bo", WORDS, WORDS]);
    await box.leave();
  });

  it("#8350: a second Enter cannot send the other window's replacement for Bo", async () => {
    const world = await adaAndBo();
    const home = `engine:${world.me.client.state.connection.gatewayId}|${world.key}`;
    storage.set(ENTRY + home, entryValue("Hello Ada", null));
    const box = composerOf(world, async () => ({}));
    await box.open();
    expect(box.text()).toBe("Hello Ada");
    storage.set(ENTRY + home, entryValue("Only for Bo", null));
    storage.set(
      `clawtrate.draft-hand-to.${home}`,
      JSON.stringify({ botId: world.bo, name: "Bo", insert: "@Bo" }),
    );
    await box.press("Enter");
    const after = [box.text(), box.chip(), box.waiting()];
    await box.press("Enter");
    await box.leave();
    expect([after, box.sent.map((s) => [s.text, s.handTo ?? null])]).toEqual([
      ["", null, 0],
      [["Hello Ada", null]],
    ]);
  });

  it("#4324: Edit on a message queued for the task's own bot never leaves its words with the bot chosen since", async () => {
    const { box } = await queued();
    await box.chooseBot();
    await box.type(WORDS);
    await waitUntil(() => box.edit() !== undefined, "the queued message");
    await act(async () => (box.edit()!.props.onClick as () => void)());
    await waitUntil(() => box.text().includes("Then the pots."), "its words back");
    expect([box.chip(), box.text()]).toEqual([null, "Then the pots."]);
    await box.cancel();
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.leave();
  });

  it("#4324: a bot that is gone when the draft comes back stays on it: the send is refused, and the words stay", async () => {
    const world = await adaAndBo();
    const box = composerOf(world);
    await box.open();
    await box.chooseBot();
    await box.type(WORDS);
    await box.leave();
    const read = await world.me.apply({ type: "readBotDelete", botId: world.bo });
    await world.me.apply({
      type: "deleteBot",
      botId: world.bo,
      stamp: read.stamp,
      reviewed: reviewOf(read),
      typed: "Bo",
      deleteFiles: false,
    });
    await until(world.me.client, (state) => !state.bots.some((each) => each.id === world.bo));
    await box.open();
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.press("Enter");
    await waitUntil(() => box.notices.length > 0, "the refusal");
    expect(box.sent).toMatchObject([{ handTo: world.bo }]);
    expect(box.notices[0]!.reason).toBe("Bo was removed.");
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    const { items } = world.me.client.state.transcripts[world.key]!;
    expect(items).toEqual([]);
    await box.leave();
  });

  it("#7143: Up then Return cannot send the previous message past the bot just chosen", async () => {
    const world = await adaAndBo();
    const { me, key } = world;
    await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "For Ada." });
    await until(me.client, (state) => state.transcripts[key]?.items[0]);
    const box = composerOf(world);
    await box.open();
    await box.chooseBo();
    await box.press("ArrowUp");
    expect([box.chip(), box.text()]).toEqual(["Bo", ""]);
    await box.press("Enter");
    expect(box.sent).toHaveLength(0);
    await box.type(WORDS);
    await box.press("Enter");
    expect(box.sent[0]).toMatchObject({ handTo: world.bo, text: WORDS });
    await box.leave();
  });

  it("#7143: Up keeps the skill chosen from the bot's menu with no words in the box", async () => {
    const world = await adaAndBo([
      { type: "commands", commands: [{ kind: "skill", name: "plan" }] },
      { type: "say", pieces: ["Hello."] },
    ]);
    const { me, key } = world;
    await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: WORDS });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const box = composerOf(world);
    await box.open();
    await box.choose("/plan");
    expect([box.skill(), box.text()]).toEqual(["skill", ""]);
    await box.press("ArrowUp");
    expect([box.skill(), box.text()]).toEqual(["skill", ""]);
    await box.leave();
  });

  it.each(["task", "app", "open file", "spaces"])(
    "#7143: Up checks what is beside the words before recall with %s in the box",
    async (choice) => {
      const world = await adaAndBo();
      const { me, key } = world;
      await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: WORDS });
      await until(me.client, (state) => state.transcripts[key]?.items[0]);
      const home = `engine:${me.client.state.connection.gatewayId}|${key}`;
      if (choice === "task") storage.set(`clawtrate.draft-tasks.${home}`, '["another"]');
      if (choice === "open file")
        setReadingAsk({
          gatewayId: me.client.state.connection.gatewayId,
          taskKey: key,
          page: null,
          chip: false,
          slot: null,
          file: { key: "f", name: "plan.pdf", type: "application/pdf", bytes: 2 },
          attach: () => new Promise(() => {}),
          onSent() {},
        });
      const box = composerOf(choice === "app" ? { ...world, appId: "garden" } : world);
      await box.open();
      try {
        if (choice === "spaces") await box.type("   ");
        const before = box.text();
        await box.press("ArrowUp");
        expect(box.text()).toBe(choice === "spaces" ? WORDS : before);
      } finally {
        await box.leave();
        setReadingAsk(null);
      }
    },
  );

  it("#4324: the up arrow brings a sent message back with the bot it went to", async () => {
    const world = await adaAndBo();
    const box = composerOf(world);
    await box.open();
    await box.chooseBot();
    await box.type(WORDS);
    await box.press("Enter");
    await until(world.me.client, (state) =>
      state.transcripts[world.key]?.items.find((item) => item.handedTo?.answer),
    );
    await waitUntil(() => box.text() === "", "an empty field");
    await box.press("ArrowUp");
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.leave();
  });

  it("#4324: while a bot is chosen, Send's menu offers no new task and its keys start none", async () => {
    const world = await adaAndBo();
    const box = composerOf(world);
    const offered = () => box.menu().map((row) => textOf(row));
    await box.open();
    await box.type(WORDS);
    await box.openSendMenu();
    expect(offered().join()).toContain("Start as new task");
    await box.leave();
    await box.open();
    await box.type("");
    await box.chooseBot();
    await box.type(WORDS);
    await box.openSendMenu();
    expect(offered().join()).not.toContain("Start as new task");
    await box.press("Enter", { shiftKey: true, metaKey: true, ctrlKey: true });
    expect(box.sent).toEqual([]);
    expect([box.chip(), box.text()]).toEqual(["Bo", WORDS]);
    await box.leave();
  });
});
