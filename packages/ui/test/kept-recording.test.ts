// A recording that waits for its words, through the real composer (#4658): only Discard ends it, or its
// words in the message. One test for each other way out. No microphone and no service.
import {
  initialState,
  MAX_RECORDING_MS,
  noDesktopUpdates,
  RECORDING_KEPT,
  scriptedSpeech,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type SpeechServices,
  type SpeechStep,
  type SpeechWith,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ChatCovered, OpenSettings } from "../src/settings-close.ts";
import type { CallScope } from "../src/Call.tsx";
import { Composer, keepTakenBack, recordingIn } from "../src/Composer.tsx";
import { DICTATION_WORDS } from "../src/dictation.ts";
import { readDraftApp, writeEntry } from "../src/kept-drafts.ts";
import { deleteQuestion } from "../src/task-menu.ts";
import { UpdateButton } from "../src/TitleBar.tsx";
import { followUnsent, tasksGone, tasksListed, useUnsentHere } from "../src/unsent-here.ts";
import { restartWaitingMessages } from "../src/update-restart.ts";
import { SECRET_WORDS } from "../src/secret-draft.ts";
import { act, create, setUpRailWorld, storage, textOf, type Renderer } from "./rail-harness.ts";

const calling = vi.hoisted(() => ({ scope: null as unknown }));
vi.mock("../src/Call.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useCall: () => calling.scope,
}));
setUpRailWorld();
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  calling.scope = null;
});

const WORDS: SpeechStep[] = [
  { after: 0, event: { kind: "words", text: "Water bed 3.", final: true } },
];
const REFUSED: SpeechStep[] = [
  { after: 0, event: { kind: "sending" } },
  { after: 0, event: { kind: "failed", message: "Couldn’t reach OpenAI.", kept: true } },
];

const event = (sequence: number, kind: string, payload: object) =>
  ({
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "beds" },
    ...{ kind, payload, occurredAt: sequence },
  }) as never;
/** The bot at work, before it asks. */
const WORKING = applyEvents(
  fromSnapshot({
    ...{ t: "task.snapshot", taskId: "beds", sequence: 0, earlier: false },
    task: { id: "beds", botId: "ada", title: "Garden", status: "waiting", waitingFor: "question" },
    ...{ messages: [], turns: [], items: [], requests: [] },
  } as never),
  [
    event(1, "message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
    }),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
  ],
);
type Chat = typeof WORKING;
const asks = (requestId: string, secret: boolean, at = 3) =>
  event(at, "request.changed", {
    ...{ turnId: "u1", requestId, kind: "question", prompt: "Which key?" },
    ...{ options: [], status: "open", ...(secret && { secret }) },
  });
const ELSEWHERE = event(4, "request.answered", {
  ...{ turnId: "u1", requestId: "q1", answer: { text: "Another one" } },
});

let worlds = 0;
/** A window with one composer at a time, for the task named, on a host that listens with OpenAI. */
function world({
  afterReady = [],
  finish = REFUSED,
  again = [WORDS],
  chat,
}: {
  afterReady?: readonly SpeechStep[];
  finish?: readonly SpeechStep[];
  /** What comes of each Try again, in turn. */
  again?: readonly (readonly SpeechStep[])[];
  /** What is in the chat `beds`, on an engine. */
  chat?: Chat;
} = {}) {
  const sent: BridgeCommand[] = [];
  const connection = {
    ...{ ...initialState.connection, gatewayId: "here", target: 1, connectedAt: 9 },
    ...{ status: "connected", engine: true, canAnswer: true, canOperate: true },
  };
  const state = chat ? ({ ...initialState, connection } as typeof initialState) : initialState;
  const answers = [...again];
  const number = ++worlds;
  const source = scriptedSpeech([{ after: 0, event: { kind: "ready" } }, ...afterReady], {
    onFinish: () => finish,
    onAgain: () => answers.shift() ?? WORDS,
  });
  let now: SpeechServices = { dictation: "openai", offered: ["openai"], keys: ["openai"] };
  const heard = new Set<() => void>();
  const tell = () => [...heard].forEach((listener) => listener());
  let hide = () => {};
  source.onWindowHidden = (listener) => {
    hide = listener;
    return () => {};
  };
  // Dictate is a choice, as on the Mac: Off with the service chosen "off".
  source.choice = {
    on: () => now.dictation !== "off",
    set() {},
    subscribe(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
  };
  source.services = {
    now: () => now,
    subscribe(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
    use: async () => ({ used: true, says: null }),
    stopUse() {},
    leave: async () => null,
    disconnect: async () => null,
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: BridgeCommand) => {
      if (/^(answerQuestion|sendMessage|createTask)$/.test(command.type)) sent.push(command);
      return null;
    },
    info: { kind: "desktop", version: "0.0.0-test" },
    speech: source,
  } as unknown as ClawtrateBridge;
  let tree: Renderer;
  const focusRef = { current: null as unknown };
  const scope = `engine:${number}`;
  const composer = (task: string, appId?: string) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Composer, {
        key: task,
        appId,
        bot: { id: "ada", name: "Ada" },
        // Drafts outlive a composer too: each world has its own.
        gateway: `engine:${number}`,
        gatewayId: "here",
        taskKey: task,
        transcript: chat && task === "beds" ? transcriptOf(task, chat, 50) : undefined,
        connected: true,
        notesHost: {},
        notices: [],
        needsYou: null,
        onReview: () => {},
        onNotice: () => {},
        onDismissNotice: () => {},
        onClearNotices: () => {},
        onAnnounce: () => {},
        focusRef,
        limits: null,
        canAnswer: true,
      } as unknown as ComponentProps<typeof Composer>),
    });
  const openSettings = vi.fn();
  const draw = (task: string, covered = false, appId?: string) =>
    createElement(
      ChatCovered.Provider,
      { value: covered },
      createElement(OpenSettings.Provider, { value: openSettings }, composer(task, appId)),
    );
  const found = (testId: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
    )[0];
  const run = (ms = 0) => act(() => void vi.advanceTimersByTime(ms));
  const press = async (testId: string) => {
    await act(() => (found(testId)!.props.onClick as () => void)());
    // Each step of the source has a timer of its own.
    await run(5);
  };
  const line = () => {
    const at = found("dictation-line");
    return at ? textOf(at) : null;
  };
  return {
    engine: String(number),
    source,
    bridge,
    number,
    heard,
    found,
    run,
    press,
    line,
    openSettings,
    chooseOriginal: () =>
      act(() => {
        const button = tree.root.findAll(
          (node) => node.type === "button" && textOf(node) === "Use OpenAI",
        )[0]!;
        (button.props.onClick as () => void)();
      }),
    text: () => found("composer-input")!.props.value,
    draft: (text: string) => writeEntry(`${scope}|beds`, text, false, "", null),
    select: (selectionStart: number, selectionEnd: number) => {
      focusRef.current = { selectionStart, selectionEnd, focus() {}, setSelectionRange() {} };
    },
    takeBack: (text: string) =>
      act(() =>
        keepTakenBack(
          scope,
          { gatewayId: String(number), taskKey: "beds" },
          { id: text },
          { text, attachments: [] },
        ),
      ),
    open: (task = "beds") =>
      act(() => {
        tree = create(draw(task));
      }),
    go: (task: string, appId?: string) => act(() => tree.update(draw(task, false, appId))),
    removeApp: () =>
      act(() => {
        const [button] = tree.root.findAllByProps({ "aria-label": "Remove app" });
        (button!.props.onClick as () => void)();
      }),
    app: () => readDraftApp(`engine:${number}|beds`),
    sent,
    /** What is in the chat is `now` from here on. */
    async tell(now: Chat) {
      chat = now;
      await act(() => tree.update(draw("beds")));
      await run(5);
    },
    async enter(keys: object = {}) {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} };
      const at = { preventDefault() {}, stopPropagation() {}, currentTarget, nativeEvent: {} };
      const field = found("composer-input")!.props as { onKeyDown(event: object): void };
      await act(() => field.onKeyDown({ ...at, key: "Enter", ...keys }));
      await run(5);
    },
    /** Discard while it listens. */
    async giveUp() {
      const [button] = found("dictation")!.findAll(
        ({ type, props }) =>
          type === "button" &&
          (props["aria-label"] === DICTATION_WORDS.discard ||
            props.children === DICTATION_WORDS.discard),
      );
      await act(() => (button!.props.onClick as () => void)());
      await run(5);
    },
    /** Dictate on this Mac, given up, while the recording waits; then its own service again. */
    async listenHere() {
      await this.choose("device");
      await this.press("dictate");
      expect(source.listens).toBeGreaterThan(1);
      await this.giveUp();
      await this.choose("openai");
    },
    /** The recording outlives a composer: the next world begins without one. */
    async close() {
      if (found("dictation")) await this.giveUp();
      if (found("dictate-discard")) await press("dictate-discard");
      await act(() => tree.unmount());
    },
    choose: (dictation: SpeechWith) =>
      act(() => {
        now = { ...now, dictation };
        tell();
      }),
    /** Disconnect all speech APIs: no key, no yes, and the Mac does the work again. */
    disconnect: () =>
      act(() => {
        now = { ...now, dictation: "device", keys: [] };
        tell();
      }),
    settings: (covered: boolean) => act(() => tree.update(draw("beds", covered))),
    hideWindow: () => act(() => hide()),
    /** Dictate for `ms`, then Done: no words come. */
    async fail(ms = 2_000) {
      await press("dictate");
      await run(ms);
      await press("dictation-done");
      expect(line()).toContain("Couldn’t reach OpenAI.");
      expect(found("dictate-again")).toBeDefined();
    },
  };
}

const FOR = (name: string) =>
  `Dictation stopped. This recording is for ${name}. Use ${name} Discard`;

/** The title bar reads what the real composer holds. No update is installed. */
async function ready(at: ReturnType<typeof world>) {
  const state = {
    ...initialState,
    connection: { ...initialState.connection, gatewayId: String(at.number) },
    bots: [{ id: "ada", name: "Ada" }],
    tasksByBot: { ada: [{ key: "beds" }] },
  } as unknown as ClawtrateState;
  const restart = vi.fn(async () => {});
  const reading = {
    restart,
    pending: null,
    host: noDesktopUpdates,
    snapshot: {
      runningVersion: "1.0.0",
      selectedTrack: "stable",
      tracks: [{ track: "stable", source: "stable.example" }],
      state: { kind: "verified", version: "1.1.0", offerId: "A", size: 100 },
      install: { kind: "restart-available", offerId: "A" },
    },
  } as unknown as ComponentProps<typeof UpdateButton>["reading"];
  function Button() {
    return createElement(UpdateButton, {
      reading,
      waitingMessages: restartWaitingMessages(state, useUnsentHere()),
      onOpenUpdates: () => {},
    });
  }
  let bar!: Renderer;
  await act(() => {
    bar = create(
      createElement(BridgeProvider, { bridge: at.bridge, children: createElement(Button) }),
    );
  });
  const press = (name: string) =>
    act(() => {
      const button = bar.root.findAll(
        (node) => node.type === "button" && textOf(node) === name,
      )[0]!;
      (button.props.onClick as (event: unknown) => void)({
        currentTarget: { closest: () => null },
      });
    });
  const questions = () => bar.root.findAll((node) => node.type === "dialog").map(textOf);
  return { restart, press, questions, close: () => act(() => bar.unmount()) };
}

describe("a recording that waits", () => {
  it("#7380: a late transcription replaces only the selection below messages returned while settling", async () => {
    const at = world({
      finish: [{ after: 100, event: { kind: "words", text: "Water bed 3.", final: true } }],
    });
    at.draft("Today: weed. Then rest.");
    await at.open();
    at.select(7, 12);
    await at.press("dictate");
    await at.run(2_000);
    await at.press("dictation-done");
    await at.takeBack("Second message");
    await at.takeBack("First message");
    await at.run(100);
    expect(at.text()).toBe("First message\n\nSecond message\n\nToday: Water bed 3. Then rest.");
    await at.close();
  });

  it("#7380: words begun in an empty box go after the message that comes back", async () => {
    const at = world({ finish: WORDS });
    await at.open();
    await at.press("dictate");
    await at.run(2_000);
    await at.takeBack("First.");
    await at.press("dictation-done");
    expect(at.text()).toBe("First. Water bed 3.");
    await at.close();
  });

  it("#7380: leaving a settling chat puts words heard on the Mac after the returned message", async () => {
    const at = world({ afterReady: WORDS });
    at.draft("weed.");
    await at.open();
    await at.choose("device");
    at.select(0, 5);
    await at.press("dictate");
    await at.takeBack("Leave this intact.");
    await at.go("roses");
    expect(at.text()).toBe("");
    await at.go("beds");
    expect(at.text()).toBe("Leave this intact.\n\nWater bed 3.");
    await at.close();
  });

  it("#7367: deleting the task names its recording and drops it even after leaving the task", async () => {
    const at = world();
    await at.open();
    await at.fail();
    const remove = recordingIn(at.engine, "beds");
    expect(remove).toBeTruthy();
    expect(deleteQuestion("Beds", "Ada", false, undefined, 0, false, !!remove).body).toContain(
      "Your Dictate recording in this task goes too.",
    );
    expect(recordingIn("another", "beds")).toBeNull();
    await at.go("roses");
    await at.press("dictate");
    expect(at.line()).toContain(DICTATION_WORDS.elsewhere);
    expect(recordingIn(at.engine, "roses")).toBeNull();
    expect(at.source.kept.drops).toBe(0);
    await act(() => remove!());
    expect(at.source.kept.drops).toBe(1);
    expect(at.line()).toBeNull();
    await at.fail();
    await act(() => recordingIn(at.engine, "roses")!());
    expect(at.line()).toBeNull();
    expect(at.source.kept.drops).toBe(2);
    await at.close();
  });

  it("#7367: a task deleted elsewhere leaves only Discard, without sending anyone back there", async () => {
    const at = world();
    await at.open();
    tasksListed(at.engine, ["beds"], true);
    await at.fail();
    await at.go("roses");
    await at.press("dictate");
    expect(tasksListed(at.engine, ["roses"], false)).toEqual([]);
    expect(at.line()).toContain(DICTATION_WORDS.elsewhere);
    await act(() => tasksGone(at.engine, tasksListed(at.engine, ["roses"], true)));
    expect(at.line()).toContain("The task with your recording is gone.");
    expect(at.found("dictate-again")).toBeUndefined();
    expect(at.source.kept.drops).toBe(0);
    await at.press("dictate-discard");
    expect(at.source.kept.drops).toBe(1);
    await at.fail();
    await at.close();
  });

  it.each(["beds", "roses"])(
    "#7096: Restart asks about the recording in beds with %s open, and Cancel leaves Try again working",
    async (task) => {
      const at = world();
      await at.open();
      const bar = await ready(at);
      let lost: readonly string[] = [];
      const stop = followUnsent((_, keys) => {
        lost = keys;
      });
      try {
        await at.fail();
        if (task !== "beds") await at.go(task);
        await bar.press("Restart");
        expect(bar.restart).not.toHaveBeenCalled();
        expect(bar.questions()).toEqual([
          expect.stringContaining("A recording is waiting in Ada's chat. Restart and lose it?"),
        ]);
        expect(lost).toEqual([`recording engine:${at.number}|beds`]);
        await bar.press("Cancel");
        expect(bar.questions()).toEqual([]);
        expect(bar.restart).not.toHaveBeenCalled();
        if (task !== "beds") await at.go("beds");
        await at.press("dictate-again");
        expect(at.text()).toBe("Water bed 3.");
        expect(lost).toEqual([]);
        await bar.press("Restart");
        expect(bar.restart).toHaveBeenCalledOnce();
      } finally {
        stop();
        await bar.close();
        await at.go("beds");
        await at.close();
      }
    },
  );

  it("#7096: no extra question with no recording or after Discard in another chat", async () => {
    const at = world();
    await at.open();
    const bar = await ready(at);
    await bar.press("Restart");
    expect(bar.restart).toHaveBeenCalledOnce();
    await at.fail();
    await at.go("roses");
    await at.press("dictate");
    await at.press("dictate-discard");
    await bar.press("Restart");
    expect(bar.restart).toHaveBeenCalledTimes(2);
    expect(bar.questions()).toEqual([]);
    await bar.close();
    await at.close();
  });

  it("#7096: a recording still being made counts for deleting its chat, and Restart doesn't call it waiting", async () => {
    const at = world();
    await at.open();
    const bar = await ready(at);
    await at.press("dictate");
    expect(recordingIn(at.engine, "beds")).toBeTruthy();
    await bar.press("Restart");
    expect(bar.questions()).toEqual([]);
    expect(bar.restart).toHaveBeenCalledOnce();
    await bar.close();
    await at.close();
  });

  it("#7096: a recording in a deleted chat stops holding Restart and Quit until the chat returns", async () => {
    const at = world();
    await at.open();
    const bar = await ready(at);
    const id = String(at.number);
    const lost: (readonly string[])[] = [];
    const stop = followUnsent((_, keys) => lost.push(keys));
    try {
      await at.fail();
      await at.go("roses");
      await act(() => tasksGone(id, ["beds"]));
      expect(lost.at(-1)).toEqual([]);
      await bar.press("Restart");
      expect(bar.restart).toHaveBeenCalledOnce();
      await act(() => {
        tasksListed(id, ["beds"], true);
      });
      await bar.press("Restart");
      expect(bar.restart).toHaveBeenCalledOnce();
      expect(lost.at(-1)).toEqual([`recording engine:${id}|beds`]);
      expect(bar.questions()).toHaveLength(1);
    } finally {
      stop();
      await bar.close();
      await at.go("beds");
      await at.close();
    }
  });

  it("#7376: taking the app off while speaking keeps Dictate going and leaves it off the message", async () => {
    const at = world({ finish: WORDS });
    await at.open();
    await at.go("beds", "garden");
    await at.press("dictate");
    await at.run(2_000);
    await at.removeApp();
    expect(at.source.microphoneOn).toBe(true);
    await at.press("dictation-done");
    expect(at.text()).toBe("Water bed 3.");
    expect(at.app()).toBe("");
    expect(at.source.listens).toBe(1);
    await at.close();
  });

  it("#7376: adding the app while the Mac listens keeps the same dictation and tags its words", async () => {
    const at = world({ finish: WORDS });
    await at.open();
    await at.choose("device");
    await at.press("dictate");
    await at.go("beds", "garden");
    expect(at.source.microphoneOn).toBe(true);
    await at.press("dictation-done");
    expect(at.text()).toBe("Water bed 3.");
    expect(at.app()).toBe("garden");
    expect(at.source.listens).toBe(1);
    await at.close();
  });

  it("#8557: why dictation stopped goes once the message is sent", async () => {
    const at = world({
      afterReady: [
        ...WORDS,
        { after: 0, event: { kind: "failed", message: "There was a long pause." } },
      ],
    });
    await at.open();
    await at.choose("device");
    await at.press("dictate");
    expect(at.text()).toBe("Water bed 3.");
    expect(at.line()).toBe("Dictation stopped. There was a long pause.");
    await at.enter();
    expect(at.sent).toMatchObject([{ type: "sendMessage", text: "Water bed 3." }]);
    expect(at.text()).toBe("");
    expect(at.line()).toBeNull();
    await at.close();
  });

  it("#4658: the line under a failure says how long it waits, once, and one that kept none doesn't", async () => {
    const at = world();
    await at.open();
    await at.fail();
    expect(at.line()).toBe(
      "Dictation stopped. Couldn’t reach OpenAI. Your recording is still here until you quit Clawtrate. Try again Discard",
    );
    await at.press("dictate-discard");
    await at.press("dictate");
    await at.run(2_000);
    await at.go("roses");
    await at.go("beds");
    expect(at.line()).toBe(
      "Dictation stopped. Your recording is still here until you quit Clawtrate. Transcribe Discard",
    );
    await at.close();
    const none = world({
      finish: [{ after: 0, event: { kind: "failed", message: "No words were heard." } }],
    });
    await none.open();
    await none.press("dictate");
    await none.press("dictation-done");
    expect(none.line()).toBe("Dictation stopped. No words were heard.");
    await none.close();
  });

  it("#4658: from the press until Discard an update doesn't install by itself, whichever task is open and with the microphone hidden", async () => {
    const at = world({ finish: [REFUSED[0]!, { ...REFUSED[1]!, after: 1_000 }] });
    const told: (boolean | number)[] = [];
    await at.open();
    const stop = followUnsent((holds) => told.push(holds));
    expect(told).toEqual([false]);
    await at.press("dictate");
    expect(told).toEqual([false, true]);
    await at.run(2_000);
    await at.press("dictation-done");
    await at.run(2_000);
    expect(at.line()).toContain("Couldn’t reach OpenAI.");
    await at.go("roses");
    await at.choose("off");
    await at.choose("openai");
    await at.go("beds");
    // Quit also learns where the recording waits, with the idle hold still in place.
    expect(told).toEqual([false, true, true]);
    await at.press("dictate-discard");
    expect(told).toEqual([false, true, true, false]);
    stop();
    await at.close();
  });

  it("#4658: discarded from another task, it no longer holds an update back", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.go("roses");
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    await at.press("dictate");
    await at.press("dictate-discard");
    expect(told).toEqual([true, false]);
    stop();
    await at.close();
  });

  it("#4658: the note about another task's recording goes with the microphone, so its Discard always discards", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.go("roses");
    await at.press("dictate");
    expect(at.line()).toContain(DICTATION_WORDS.elsewhere);
    await at.choose("off");
    expect(at.line()).toBeNull();
    await at.choose("openai");
    await at.press("dictate-discard");
    expect(at.source.kept.drops).toBe(1);
    await at.go("beds");
    expect(at.line()).toBeNull();
    await at.close();
  });

  it("#4658: a failure keeps it, and so does a failure after Try again: only its words end it", async () => {
    const at = world({ again: [REFUSED, REFUSED, WORDS] });
    await at.open();
    await at.fail();
    for (let more = 0; more < 2; more++) {
      await at.press("dictate-again");
      expect(at.line()).toContain("Couldn’t reach OpenAI.");
      expect(at.text()).toBe("");
    }
    await at.press("dictate-again");
    expect(at.text()).toBe("Water bed 3.");
    expect(at.line()).toBeNull();
    expect(at.source.kept.drops).toBe(0);
    await at.close();
  });

  it("#4658: Discard ends it, and the next press of Dictate listens", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.press("dictate-discard");
    expect(at.line()).toBeNull();
    expect(at.source.kept.drops).toBe(1);
    await at.press("dictate");
    expect(at.source.listens).toBe(2);
    await at.close();
  });

  it("#4658: a second press of Dictate starts nothing and leaves it there", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.press("dictate");
    expect(at.source.listens).toBe(1);
    expect(at.source.kept.drops).toBe(0);
    await at.press("dictate-again");
    expect(at.text()).toBe("Water bed 3.");
    await at.close();
  });

  it("#4658: a press of Dictate in another task says where it waits and starts nothing, until it is discarded there", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.go("roses");
    expect(at.line()).toBeNull();
    await at.press("dictate");
    expect(at.source.listens).toBe(1);
    expect(at.line()).toBe(`Dictation couldn’t start. ${DICTATION_WORDS.elsewhere} Discard`);
    await at.go("beds");
    expect(at.line()).toContain("Couldn’t reach OpenAI.");
    await at.go("roses");
    await at.press("dictate");
    await at.press("dictate-discard");
    expect(at.line()).toBeNull();
    expect(at.source.kept.drops).toBe(1);
    await at.press("dictate");
    expect(at.source.listens).toBe(2);
    await at.go("beds");
    expect(at.source.kept.keeps).toBe(0);
    await at.close();
  });

  it("#4658: switching chats keeps it, while it records, while it is on its way and after a failure", async () => {
    for (const when of ["recording", "sending", "failed"] as const) {
      const at = world({ finish: when === "sending" ? [REFUSED[0]!] : REFUSED });
      await at.open();
      if (when === "failed") await at.fail();
      else {
        await at.press("dictate");
        await at.run(2_000);
        if (when === "sending") await at.press("dictation-done");
      }
      await at.go("roses");
      expect(at.line(), when).toBeNull();
      await at.go("beds");
      expect(at.line(), when).toContain(when === "failed" ? "Couldn’t reach" : RECORDING_KEPT);
      expect(at.source.kept.agains, when).toBe(0);
      await at.press("dictate-again");
      expect(at.text(), when).toBe("Water bed 3.");
      expect(at.source.kept.drops, when).toBe(0);
      await at.close();
    }
  });

  it("#7245: Settings stops a service recording and keeps it for Transcribe or Discard", async () => {
    for (const transcribe of [true, false]) {
      const at = world({
        afterReady: [
          { after: MAX_RECORDING_MS, event: { kind: "limit" } },
          { after: 0, event: { kind: "sending" } },
          ...WORDS,
        ],
      });
      await at.open();
      await at.press("dictate");
      await at.run(2_000);
      expect(at.source.microphoneOn).toBe(true);
      await at.settings(true);
      expect(at.source.microphoneOn).toBe(false);
      await at.run(MAX_RECORDING_MS);
      await at.settings(false);
      expect(at.source.finishes).toBe(0);
      expect(at.source.kept).toEqual({ keeps: 1, agains: 0, drops: 0 });
      expect(at.line()).toContain("Transcribe Discard");
      await at.press(transcribe ? "dictate-again" : "dictate-discard");
      expect(at.source.kept.agains).toBe(transcribe ? 1 : 0);
      expect(at.source.kept.drops).toBe(transcribe ? 0 : 1);
      expect(at.text()).toBe(transcribe ? "Water bed 3." : "");
      expect(at.line()).toBeNull();
      await at.close();
    }
  });

  it("#7245: on-device dictation continues while Settings is open", async () => {
    const at = world({ finish: WORDS });
    await at.open();
    await at.choose("device");
    await at.press("dictate");
    await at.settings(true);
    expect(at.source.microphoneOn).toBe(true);
    await at.settings(false);
    await at.press("dictation-done");
    expect(at.text()).toBe("Water bed 3.");
    await at.close();
  });

  it("#7245: opening Settings after Done lets the requested transcription finish", async () => {
    const at = world({ finish: [{ ...WORDS[0]!, after: 1_000 }] });
    await at.open();
    await at.press("dictate");
    await at.run(2_000);
    await at.press("dictation-done");
    await at.settings(true);
    await at.run(1_000);
    await at.settings(false);
    expect(at.text()).toBe("Water bed 3.");
    expect(at.source.kept.keeps).toBe(0);
    await at.close();
  });

  it("#4658: hiding or closing the window keeps it", async () => {
    const at = world();
    await at.open();
    await at.press("dictate");
    await at.run(2_000);
    await at.hideWindow();
    expect(at.line()).toContain(RECORDING_KEPT);
    await at.hideWindow();
    await at.press("dictate-again");
    expect(at.text()).toBe("Water bed 3.");
    expect(at.source.kept.drops).toBe(0);
    await at.close();
  });

  it.each(["elevenlabs", "device"] as const)(
    "#4658: with %s chosen a recording can only be sent again after choosing its original service",
    async (other) => {
      const at = world();
      await at.open();
      await at.fail();
      await at.choose(other);
      expect(at.line()).toBe(FOR("OpenAI"));
      expect(at.found("dictate-again")).toBeUndefined();
      await at.choose("openai");
      await at.press("dictate-again");
      expect(at.text()).toBe("Water bed 3.");
      expect(at.source.kept.drops).toBe(0);
      await at.close();
    },
  );

  it("#8542: a kept recording opens its original service without sending it or answering a bot", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.choose("elevenlabs");
    await at.chooseOriginal();
    expect(at.openSettings).toHaveBeenCalledWith("voice", false, "voice-key:local:openai");
    expect(at.source.kept.agains).toBe(0);
    expect(at.source.kept.drops).toBe(0);
    await at.close();
  });

  it("#4658: the keys disconnected or the microphone hidden doesn't end it", async () => {
    const at = world();
    await at.open();
    await at.fail();
    await at.disconnect();
    expect(at.line()).toBe(FOR("OpenAI"));
    await at.choose("off");
    expect(at.found("dictate")).toBeUndefined();
    expect(at.line()).toBeNull();
    await at.choose("openai");
    expect(at.line()).toContain("Couldn’t reach OpenAI.");
    expect(at.source.kept.drops).toBe(0);
    await at.close();
  });

  it("#4658: a call leaves it alone: out of sight during the call, there again after it", async () => {
    const at = world();
    const start = vi.fn();
    const call = (on: boolean) =>
      ({
        offer: { shown: true, disabled: false },
        on,
        start,
        clearLine() {},
        setDictating() {},
      }) as unknown as CallScope;
    calling.scope = call(false);
    await at.open();
    await at.fail();
    await at.press("call");
    expect(start).toHaveBeenCalledTimes(1);
    calling.scope = call(true);
    await at.go("beds");
    expect(at.line()).toBeNull();
    calling.scope = call(false);
    await at.go("beds");
    expect(at.line()).toContain("Couldn’t reach OpenAI.");
    expect(at.source.kept.drops).toBe(0);
    await at.press("dictate-again");
    expect(at.text()).toBe("Water bed 3.");
    await at.close();
  });

  it("#4658: one cut off as it began is let go without a word", async () => {
    const at = world();
    await at.open();
    await at.press("dictate");
    await at.run(90);
    await at.go("roses");
    await at.go("beds");
    expect(at.line()).toBeNull();
    expect(at.source.kept).toMatchObject({ keeps: 0, drops: 1 });
    await at.close();
  });

  it("#4658: the last minute is announced once, while the time goes on", async () => {
    const at = world();
    await at.open();
    await at.press("dictate");
    const said: string[] = [];
    for (let ms = 0; ms < MAX_RECORDING_MS - 1_000; ms += 1_000) {
      await at.run(1_000);
      const local = at.found("dictation-local")!;
      expect(local.props.role).toBe("status");
      const words = textOf(local);
      if (said.at(-1) !== words) said.push(words);
    }
    expect(said).toEqual([DICTATION_WORDS.away("openai"), DICTATION_WORDS.near("openai")]);
    expect(textOf(at.found("dictation-time")!)).toBe("9:59");
    await at.close();
  });
});

describe("what a recording was said for", () => {
  const SAID = "Water bed 3.";
  const SECRET = applyEvents(WORKING, [asks("q1", true)]);
  type World = ReturnType<typeof world>;
  /** What happens between the recording and the Try again that brings its words. */
  const between: [string, (at: World) => Promise<void>][] = [
    ["nothing else", async () => {}],
    ["a Dictate on this Mac", (at) => at.listenHere()],
    [
      "a Dictate on this Mac, another chat and one more",
      async (at) => {
        await at.listenHere();
        await at.go("roses");
        await at.go("beds");
        await at.listenHere();
      },
    ],
    [
      "another try that failed and a Dictate on this Mac",
      async (at) => {
        await at.press("dictate-again");
        await at.listenHere();
      },
    ],
  ];
  const tries = (name: string) => (name.startsWith("another try") ? [REFUSED, WORDS] : [WORDS]);

  it.each(between)(
    "#7104: a recording for a secret answer stays one once its question has closed, after %s",
    async (name, happens) => {
      for (const next of [[], [asks("q2", false, 5)], [asks("q2", true, 5)]]) {
        storage.clear();
        const at = world({ chat: SECRET, again: tries(name) });
        await at.open();
        await at.fail();
        await at.tell(applyEvents(SECRET, [ELSEWHERE, ...next]));
        await happens(at);
        await at.press("dictate-again");
        expect(at.text()).toBe(SAID);
        expect(textOf(at.found("secret-stays")!)).toContain(SECRET_WORDS.closed.title);
        for (const keys of [{}, { altKey: true }, { shiftKey: true, metaKey: true, ctrlKey: true }])
          await at.enter(keys);
        expect([at.sent, at.text()]).toEqual([[], SAID]);
        expect(JSON.stringify([...storage])).not.toContain(SAID);
        await at.close();
        expect(JSON.stringify([...storage])).not.toContain(SAID);
      }
    },
  );

  it.each(between)(
    "#7104: a recording for a secret answer goes to its question while that is open, after %s",
    async (name, happens) => {
      storage.clear();
      const at = world({ chat: SECRET, again: tries(name) });
      await at.open();
      await at.fail();
      await happens(at);
      await at.press("dictate-again");
      expect(JSON.stringify([...storage])).not.toContain(SAID);
      await at.enter();
      expect(at.sent).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
      await at.close();
    },
  );

  it.each(between)(
    "#4124: a recording made while the run that asks for a secret is being stopped is the person's to send once its card has closed, after %s",
    async (name, happens) => {
      storage.clear();
      const stopping = applyEvents(SECRET, [event(4, "turn.stopping", { turnId: "u1" })]);
      const at = world({ chat: stopping, again: tries(name) });
      await at.open();
      await at.fail();
      await at.tell(
        applyEvents(stopping, [
          event(5, "request.skipped", { turnId: "u1", requestId: "q1" }),
          event(6, "turn.ended", { turnId: "u1", status: "stopped" }),
        ]),
      );
      await happens(at);
      await at.press("dictate-again");
      expect([at.text(), at.found("secret-stays")]).toEqual([SAID, undefined]);
      expect(JSON.stringify([...storage])).not.toContain(SAID);
      await at.enter();
      expect(at.sent).toMatchObject([{ type: "sendMessage", text: SAID }]);
      await at.close();
    },
  );

  it.each(
    between.flatMap(([name, happens]) =>
      [true, false].map((secret) => ({ name, happens, secret })),
    ),
  )(
    "#7104: a recording said as a message stays one when a question comes (secret: $secret), after $name",
    async ({ name, happens, secret }) => {
      storage.clear();
      const at = world({ chat: WORKING, again: tries(name) });
      await at.open();
      await at.fail();
      await at.tell(applyEvents(WORKING, [asks("q1", secret)]));
      await happens(at);
      await at.press("dictate-again");
      expect(at.text()).toBe(SAID);
      expect(JSON.stringify([...storage])).toContain(SAID);
      await at.enter();
      expect(at.sent).toMatchObject([{ type: "sendMessage", text: SAID }]);
      await at.close();
    },
  );
});
