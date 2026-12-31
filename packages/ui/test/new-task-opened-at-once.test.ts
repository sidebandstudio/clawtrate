// Start as new task, and the new chat opened while its first message is still on its way (#5888):
// the real composer over a real engine in this process, through the check every host makes of a
// command. The chat a person opened stays open; one they didn't open isn't held.
import {
  parseBridgeCommand,
  withThreadLinks,
  type ClawtrateBridge,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_FIRST_MS } from "../../engine-client/src/index.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

const none = () => {};
const WORDS = "Look at the printer instead";

/** The composer of a bot's chat, whose commands reach the engine as a host passes them on. */
async function chat(options: Parameters<typeof peer>[1] = {}) {
  const { address } = await engine([[{ type: "say", pieces: ["Hello."] }], [], []]);
  const me = await peer(address, options);
  const botId = await bot(me);
  const { key: at } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
  await until(me.client, (state) => state.transcripts[at]?.runs[0]?.state === "completed");
  /** What the composer asked, each until it is answered. */
  const asked: Promise<unknown>[] = [];
  const take = (command: unknown) => {
    const answer = me.apply(parseBridgeCommand(command));
    asked.push(answer.catch(none));
    return answer;
  };
  const bridge = {
    ...{ getState: () => me.client.state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke: take, send: take },
  } as unknown as ClawtrateBridge;
  const said: string[] = [];
  const notices: { title: string }[] = [];
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { engine: true, gatewayId: "e1", tasks: [], bot: none } as never,
            children: createElement(Composer, {
              ...{ bot: me.client.state.bots[0], gateway: "engine:aside", gatewayId: "e1" },
              ...{ taskKey: at, transcript: me.client.state.transcripts[at] },
              ...{ connected: true, canAnswer: true, newTasks: true },
              ...{ notesHost: {}, quoteWrap: {}, notices: [], limits: null },
              ...{ focusRef: { current: null }, onReview: none },
              onAnnounce: (words: string) => said.push(words),
              onNotice: (notice: { title: string }) => notices.push(notice),
              ...{ onDismissNotice: none, onClearNotices: none, needsYou: null },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
      onChange(event: unknown): void;
      onKeyDown(event: unknown): void;
    };
  /** Types the words and presses the keys of Start as new task. */
  const start = async () => {
    await act(() => field().onChange({ target: { value: WORDS, selectionStart: WORDS.length } }));
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const event = { preventDefault: none, stopPropagation: none, currentTarget, nativeEvent: {} };
    const keys = { key: "Enter", shiftKey: true, metaKey: true, ctrlKey: true };
    await act(() => field().onKeyDown({ ...event, ...keys }));
  };
  /** The new chat, as the sidebar lists it. */
  const listed = () =>
    until(
      me.client,
      (state) => state.tasksByBot[botId]?.find((task) => task.key !== at && !task.isMain)?.key,
    );
  /** Everything the composer asked is answered, and what it asks after that too. */
  const over = () =>
    act(async () => {
      for (let seen = -1; seen !== asked.length;) {
        seen = asked.length;
        await Promise.all(asked);
        await new Promise((resolve) => setImmediate(resolve));
      }
    });
  const close = async () => {
    await act(() => field().onChange({ target: { value: "", selectionStart: 0 } }));
    await act(() => tree.unmount());
  };
  return { me, at, start, listed, over, close, said, notices };
}

/** The ids of the messages sent to the new chat. */
const sends = (me: Peer) =>
  me.sockets
    .flatMap(({ sent }) => sent)
    .filter(
      (frame) =>
        frame.kind === "message.send" && (frame.payload as { text?: string }).text !== "Hi",
    )
    .map((frame) => frame.id);
/** The answer to the new chat's message waits; everything else comes. */
const holdAnswer = (me: Peer) => {
  me.hold.when = (frame) => frame.t === "result" && sends(me).includes(frame.id);
};
const held = (me: Peer) =>
  new Promise<void>((resolve) => {
    const look = () => me.hold.frames.length > 0 && resolve();
    me.hold.onHeld = look;
    look();
  });
const letGo = (me: Peer) => {
  me.hold.when = null;
  for (const each of me.hold.frames.splice(0)) each.deliver();
};
/** The person's words a chat shows, in it or on their way. */
const shows = (transcript: Transcript | undefined) => [
  ...(transcript?.items ?? []).flatMap((item) =>
    item.role === "user"
      ? item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []))
      : [],
  ),
  ...(transcript?.outbox ?? []).map(({ text }) => text),
];

describe("Start as new task, and its chat opened at once", () => {
  it("#5888: a new chat opened while its first message is on its way stays open and shows it", async () => {
    const at = await chat();
    holdAnswer(at.me);
    await at.start();
    const key = await at.listed();
    await at.me.apply({ type: "openSession", key });
    await until(at.me.client, (state) => shows(state.transcripts[key]).includes(WORDS));
    await held(at.me);
    letGo(at.me);
    await at.over();
    expect(at.said).toContain("Started as a new task");
    expect(at.me.session.openTasks()).toContain(key);
    const transcript = await until(
      at.me.client,
      ({ transcripts }) => transcripts[key]?.runs[0]?.state === "completed" && transcripts[key],
    );
    expect(transcript.status).toBe("ready");
    expect(shows(transcript)).toEqual([WORDS]);
    await at.close();
  });

  it("#5888: a new chat nobody opens is let go once its message went", async () => {
    const at = await chat();
    await at.start();
    const key = await at.listed();
    await at.over();
    expect(at.said).toContain("Started as a new task");
    expect(at.me.session.openTasks()).not.toContain(key);
    expect(at.me.client.state.transcripts[key]).toBeUndefined();
    await at.close();
  });

  it("#5888: a new chat made in one write with its message, as one that links a chat is, is held only when opened", async () => {
    const at = await chat();
    const { me } = at;
    const botId = me.client.state.bots[0]!.id;
    const threads = await me.apply({ type: "linkTasks", keys: [at.at] });
    const make = (words: string) =>
      me.apply({
        type: "createTask",
        botId,
        label: null,
        aside: true,
        linkKeys: [at.at],
        text: withThreadLinks(words, threads),
      });
    const { key: unopened } = await make("One");
    expect(me.session.openTasks()).not.toContain(unopened);
    expect(me.client.state.transcripts[unopened]).toBeUndefined();

    const creates = () =>
      me.sockets.flatMap(({ sent }) => sent).filter((frame) => frame.kind === "task.create");
    me.hold.when = (frame) => frame.t === "result" && frame.id === creates().at(-1)!.id;
    const making = make("Two");
    const known = new Set([at.at, unopened]);
    const key = await until(
      me.client,
      (state) => state.tasksByBot[botId]?.find((task) => !known.has(task.key) && !task.isMain)?.key,
    );
    await me.apply({ type: "openSession", key });
    await held(me);
    letGo(me);
    expect((await making).key).toBe(key);
    expect(me.session.openTasks()).toContain(key);
    await until(me.client, (state) => shows(state.transcripts[key]).length === 1);
    await at.close();
  });

  it("#5888: when its message is refused, the opened chat stays open with nothing in it, and an unopened one is let go", async () => {
    for (const opens of [true, false]) {
      const at = await chat({
        rewrite: (frame) => {
          const payload = frame.payload as { text?: unknown } | undefined;
          if (frame.kind === "message.send" && payload?.text === WORDS) payload.text = 5;
        },
      });
      const { me } = at;
      me.hold.when = (frame) => frame.t === "result" && frame.ok === false;
      await at.start();
      const key = await at.listed();
      if (opens) await me.apply({ type: "openSession", key });
      await held(me);
      letGo(me);
      await at.over();
      // The words are back in the box they were typed in, with why.
      expect(at.notices).toHaveLength(1);
      expect(me.session.openTasks().has(key)).toBe(opens);
      if (opens) {
        await until(me.client, (state) => state.transcripts[key]?.status === "ready");
        expect(shows(me.client.state.transcripts[key])).toEqual([]);
      } else expect(me.client.state.transcripts[key]).toBeUndefined();
      await at.close();
    }
  });

  it("#5888: when the connection drops while its message goes, the opened chat comes back with it once", async () => {
    const at = await chat();
    const { me } = at;
    holdAnswer(me);
    await at.start();
    const key = await at.listed();
    await me.apply({ type: "openSession", key });
    await held(me);
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.hold.when = null;
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    await at.over();
    expect(me.session.openTasks()).toContain(key);
    const transcript = await until(
      me.client,
      ({ transcripts }) =>
        transcripts[key]?.status === "ready" &&
        !transcripts[key].behind &&
        transcripts[key].outbox.length === 0 &&
        transcripts[key],
    );
    expect(shows(transcript)).toEqual([WORDS]);
    await at.close();
  });
});
