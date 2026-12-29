// A recording that waits for its words, through the real composer (#4658): only Discard ends it, or its
// words in the message. One test for each other way out. No microphone and no service.
import {
  initialState,
  MAX_RECORDING_MS,
  RECORDING_KEPT,
  scriptedSpeech,
  type ClawtrateBridge,
  type SpeechServices,
  type SpeechStep,
  type SpeechWith,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ChatCovered } from "../src/settings-close.ts";
import type { CallScope } from "../src/Call.tsx";
import { Composer } from "../src/Composer.tsx";
import { DICTATION_WORDS } from "../src/dictation.ts";
import { followUnsent } from "../src/unsent-here.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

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

let worlds = 0;
/** A window with one composer at a time, for the task named, on a host that listens with OpenAI. */
function world({
  afterReady = [],
  finish = REFUSED,
  again = [WORDS],
}: {
  afterReady?: readonly SpeechStep[];
  finish?: readonly SpeechStep[];
  /** What comes of each Try again, in turn. */
  again?: readonly (readonly SpeechStep[])[];
} = {}) {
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
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => null,
    info: { kind: "desktop", version: "0.0.0-test" },
    speech: source,
  } as unknown as ClawtrateBridge;
  let tree: Renderer;
  const composer = (task: string) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Composer, {
        key: task,
        bot: { id: "ada", name: "Ada" },
        // Drafts outlive a composer too: each world has its own.
        gateway: `engine:${number}`,
        gatewayId: "here",
        taskKey: task,
        transcript: undefined,
        connected: true,
        notesHost: {},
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
      } as unknown as ComponentProps<typeof Composer>),
    });
  const draw = (task: string, covered = false) =>
    createElement(ChatCovered.Provider, { value: covered }, composer(task));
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
    source,
    heard,
    found,
    run,
    press,
    line,
    text: () => found("composer-input")!.props.value,
    open: (task = "beds") =>
      act(() => {
        tree = create(draw(task));
      }),
    go: (task: string) => act(() => tree.update(draw(task))),
    /** The recording outlives a composer: the next world begins without one. */
    async close() {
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
  `Dictation stopped. This recording is for ${name}. To transcribe it, choose ${name} in Settings › Voice. Discard`;

describe("a recording that waits", () => {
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
    expect(told).toEqual([false, true]);
    await at.press("dictate-discard");
    expect(told).toEqual([false, true, false]);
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
    "#4658: with %s chosen its line says whose it is and offers only Discard, and its own service back it can be sent",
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
