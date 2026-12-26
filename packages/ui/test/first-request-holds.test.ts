// A new bot's first request that wasn't sent is only in the window's memory once its bot is made, so
// a restart waits for it (#4124): until it is sent, taken away, or can't be sent any more. Through
// the real window: its chat's own buttons, and what the main process is told.
import {
  emptyActivity,
  initialState,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  askBecame,
  askTaken,
  attemptAfter,
  attemptDone,
  attemptFor,
  attemptHeld,
  createFailed,
  draftTaken,
  firstRequestAsk,
  goAgain,
  keptAttempt,
  madeAway,
  placeOnce,
  requestWaits,
  unsentDraft,
  type HeldAsk,
  type Listing,
  type MadeBot,
} from "../src/bots/first-request.ts";
import type { SetupAsk } from "../src/bots/setup-ask.ts";
import { Shell } from "../src/Shell.tsx";
import { followUnsent } from "../src/unsent-here.ts";
import { act, create, setUpRailWorld, storage, textOf, waitUntil } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// The composer is drawn into an element of its own.
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
});

const ON = "e1";
const KEY = "ada-main";
const REQUEST = "Plan my week.";
const ADA: MadeBot = { on: ON, botId: "ada", made: 5 };

describe("what waits of a first request", () => {
  const stamp = { gatewayId: ON, target: 1 };
  const ask = (more: Partial<SetupAsk> = {}): SetupAsk => ({
    ...firstRequestAsk("ada", REQUEST, stamp, null)!,
    state: "unasked",
    ...more,
  });
  const held = (more: Partial<SetupAsk> = {}): HeldAsk[] => askTaken([], ask(more), ADA);
  const window = (on: string, bots: Listing["bots"], botHomes?: object[]) =>
    ({
      connection: { gatewayId: on },
      bots,
      discovery: { botsRead: null },
      ...(botHomes && { botHomes: botHomes as BotHome[] }),
    }) as Listing & { botHomes?: BotHome[] };
  const ada = { id: "ada", createdAt: 5 };
  const here = window(ON, [ada]);
  const home = (gatewayId: string | null, more: object = {}) => ({
    ...{ gatewayId, current: false, connected: true, tasksRead: true, bots: [] },
    ...more,
  });
  const CHOSE = {
    ...{ name: "Ada", account: "codex:codex", provider: "codex", model: "default" },
    ...{ effort: null, permissions: "ask" as const },
  };
  afterEach(() => {
    const kept = keptAttempt(ON);
    if (kept) attemptDone(kept);
  });

  it("#4124: one not sent waits, not one on its way, sent or taken away, nor an ask to set up", () => {
    const refused = held({ refused: "No." });
    expect(requestWaits(refused, [], here)).toBe(true);
    expect(requestWaits(held({ state: "send" }), [], here)).toBe(true);
    expect(requestWaits(held({ state: "sending" }), [], here)).toBe(false);
    expect(requestWaits(askBecame(refused, refused[0]!.ask, null), [], here)).toBe(false);
    const { request: _, ...setUp } = ask();
    expect(requestWaits(askTaken([], setUp, ADA), [], here)).toBe(false);
  });

  it("#4124: one for a bot deleted or made again, or for a computer that isn't listed, doesn't wait; one for a computer that is away does", () => {
    const refused = held({ refused: "No." });
    expect(requestWaits(refused, [], window(ON, []))).toBe(false);
    expect(requestWaits(refused, [], window(ON, [{ id: "ada", createdAt: 9 }]))).toBe(false);
    // The app is on another computer, and lists it or doesn't.
    const other = home("e2", { current: true });
    const on = (...homes: object[]) => window("e2", [], [other, ...homes]);
    expect(requestWaits(refused, [], window("e2", []))).toBe(false);
    expect(requestWaits(refused, [], on())).toBe(false);
    expect(requestWaits(refused, [], on(home(ON, { bots: [ada] })))).toBe(true);
    // Deleted there meanwhile, once that computer's own list says so.
    expect(requestWaits(refused, [], on(home(ON)))).toBe(false);
    expect(requestWaits(refused, [], on(home(ON, { tasksRead: undefined })))).toBe(true);
    expect(requestWaits(refused, [], on(home(ON, { connected: false })))).toBe(true);
    // One that hasn't said which it is may be the one it was made on.
    expect(requestWaits(refused, [], on(home(null)))).toBe(true);
  });

  it("#4124: words no press sent wait until they are in the bot's message field", () => {
    const draft = unsentDraft("ada", "", REQUEST)!;
    const drafts = draftTaken([], draft, ADA);
    expect(requestWaits([], drafts, here)).toBe(true);
    expect(requestWaits([], drafts, window(ON, []))).toBe(false);
    expect(placeOnce(draft)).toBe(REQUEST);
    expect(requestWaits([], drafts, here)).toBe(false);
  });

  it("#4124: a Create that waits to go again waits with its request, and one without, or on its way, doesn't", () => {
    const lost = new Error("The engine didn't confirm it.");
    const sent = attemptFor(null, REQUEST, [], ON, CHOSE);
    expect(requestWaits([], [], here)).toBe(false);
    const waits = attemptAfter(sent, lost)!;
    expect(requestWaits([], [], here)).toBe(true);
    expect(requestWaits([], [], window("e2", []))).toBe(false);
    goAgain(waits, [], "again", false);
    expect(requestWaits([], [], here)).toBe(false);
    attemptHeld(waits);
    expect(requestWaits([], [], here)).toBe(true);
    attemptDone(waits);
    expect(requestWaits([], [], here)).toBe(false);
    attemptAfter(attemptFor(null, "", [], ON, CHOSE), lost);
    expect(requestWaits([], [], here)).toBe(false);
  });
});

describe("a refused first request in the window", () => {
  const transcript: Transcript = {
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: KEY, status: "ready" },
    ...{ items: [], error: null, hasMore: false, live: null, loadedAt: 100 },
  };
  const bot = {
    ...{ id: "ada", name: "Ada", emoji: null, avatarUrl: null, theme: null, model: null },
    ...{ isDefault: false, createdAt: 5 },
  };
  const READ = { gatewayId: ON, target: 1, connectedAt: 9 };
  const stateOn = (): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...READ,
      ...{ status: "connected", gatewayUrl: "ws://127.0.0.1:1/ws", serverVersion: "1.5.0" },
      ...{ canOperate: true, canAnswer: true, canApprove: true, canManage: true },
      ...{ engine: true, computer: "this Mac" },
    },
    discovery: {
      ...initialState.discovery,
      ...{ status: "ready", partial: false, tasksRead: READ, botsRead: READ },
    },
    bots: [bot],
    tasksByBot: {
      ada: [
        {
          ...{ key: KEY, botId: "ada", sessionId: "s1", title: "Main", preview: null },
          ...{ updatedAt: 1, status: "idle", unread: false, isMain: true },
        },
      ],
    },
    transcripts: { [KEY]: transcript },
  });
  const LIMIT = {
    ...{ botId: "ada", botName: "Ada", tokens: 1000, resetsAt: Date.now() + 86_400_000 },
    mayChange: true,
  };
  const refusals = [
    ["with no reason of its own", () => new Error("That task does not exist.")],
    [
      "at the bot's weekly limit",
      () => Object.assign(new Error("Ada has used its tokens for the week."), { weekLimit: LIMIT }),
    ],
  ] as const;

  /** The window with Ada's chat open, whose first request the engine refuses with `why`. */
  async function refused(why: () => Error) {
    storage.set("clawtrate.selection", JSON.stringify({ bot: "ada", task: KEY }));
    let state = stateOn();
    const listeners = new Set<(state: ClawtrateState) => void>();
    let refuses = true;
    const sent: BridgeCommand[] = [];
    const invoke = async (command: BridgeCommand) => {
      if (command.type !== "sendSetupMessage") return new Promise(() => {});
      sent.push(command);
      if (refuses) throw why();
      return { messageId: "m1" };
    };
    const bridge = {
      send: async () => {},
      invoke,
      getState: () => state,
      subscribe: (listener: (state: ClawtrateState) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      info: { kind: "desktop", readOnly: false },
    } as unknown as ClawtrateBridge;
    const draw = () =>
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Shell, {
          ...{ state, info: { readOnly: false }, theme: "dark", bubbles: "on" },
          ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
        } as never),
      });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(draw());
    });
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds), undefined);
    const holds = () => told.at(-1) !== false;
    expect(holds()).toBe(false);
    const ask = firstRequestAsk("ada", REQUEST, { gatewayId: ON, target: 1 }, { id: "c1" });
    await act(async () => {
      expect(madeAway.give({ bot: ADA, ask, draft: undefined })).toBe(true);
    });
    await waitUntil(() => sent.length === 1 && holds(), "the refusal");
    const button = (words: string) =>
      tree.root.findAll((node) => node.type === "button" && textOf(node) === words);
    const notices = () =>
      tree.root.findAll((node) => node.props["data-testid"] === "rail-notice").map(textOf);
    return {
      sent,
      holds,
      button,
      notices,
      dismiss: () =>
        act(async () =>
          (
            tree.root.findAll(
              (node) => node.type === "button" && node.props["aria-label"] === "Dismiss notice",
            )[0]!.props.onClick as () => void
          )(),
        ),
      press: (words: string) => act(async () => (button(words)[0]!.props.onClick as () => void)()),
      takes: () => (refuses = false),
      change: (next: { [Part in keyof ClawtrateState]?: ClawtrateState[Part] | undefined }) =>
        act(async () => {
          state = { ...state, ...next } as ClawtrateState;
          for (const listener of listeners) listener(state);
          tree.update(draw());
        }),
      end: async () => {
        stop();
        await act(async () => tree.unmount());
      },
    };
  }

  for (const [reason, why] of refusals) {
    it(`#4124: a first request refused ${reason} holds a restart until it is sent from its chat`, async () => {
      const chat = await refused(why);
      // Refused again, it still isn't sent.
      await chat.press("Ask Ada");
      await waitUntil(() => chat.sent.length === 2 && chat.holds(), "the second refusal");
      chat.takes();
      await chat.press("Ask Ada");
      await waitUntil(() => !chat.holds(), "the send");
      expect(chat.sent).toHaveLength(3);
      expect(chat.button("Ask Ada")).toEqual([]);
      await chat.end();
    });

    it(`#4124: a first request refused ${reason} holds a restart until it is taken away, also in a chat with no messages`, async () => {
      const chat = await refused(why);
      await chat.press("Not now");
      expect(chat.holds()).toBe(false);
      expect(chat.sent).toHaveLength(1);
      expect(chat.button("Ask Ada")).toEqual([]);
      await chat.end();
    });
  }

  it("#4124: a first request refused at the bot's weekly limit and sent once anyway holds nothing back", async () => {
    const chat = await refused(refusals[1][1]);
    chat.takes();
    await chat.press("Send once anyway");
    await waitUntil(() => !chat.holds(), "the send past the limit");
    expect(chat.sent.at(-1)).toMatchObject({ pastWeekLimit: true });
    await chat.end();
  });

  it("#4124: a refused first request holds nothing back once its bot is deleted, and does again after Undo", async () => {
    const chat = await refused(refusals[0][1]);
    await chat.change({ bots: [], tasksByBot: {} });
    expect(chat.holds()).toBe(false);
    const { bots, tasksByBot } = stateOn();
    await chat.change({ bots, tasksByBot });
    expect(chat.holds()).toBe(true);
    await chat.press("Not now");
    expect(chat.holds()).toBe(false);
    await chat.end();
  });

  it("#5589: a bot that couldn't be made, a device marked and a computer's new engine, all at once, are said one after the other", async () => {
    const chat = await refused(refusals[0][1]);
    await chat.press("Not now");
    expect(chat.notices()).toEqual([]);
    const why = "Couldn't create Bo. A bot is already called Bo.";
    await act(async () => {
      createFailed.give({ why, on: ON, first: false });
      await chat.change({
        deviceMarked: { id: "mark-1", name: "Tablet", computer: "homelab", app: false },
        newEngine: { id: "engine-1", name: "homelab" },
      });
    });
    expect(chat.notices()).toEqual([expect.stringContaining(why)]);
    await chat.dismiss();
    expect(chat.notices()).toEqual([expect.stringContaining("Tablet")]);
    // Said, the engine's client takes it out.
    await chat.change({ deviceMarked: undefined });
    await chat.dismiss();
    expect(chat.notices()).toEqual([expect.stringContaining("Clawtrate on homelab isn't the one")]);
    await chat.dismiss();
    expect(chat.notices()).toEqual([]);
    await chat.end();
  });

  it("#5762: a computer's new engine is said once, with the words of a message for the one before", async () => {
    const chat = await refused(refusals[0][1]);
    await chat.press("Not now");
    // The harness's storage names nothing it keeps.
    vi.stubGlobal("localStorage", {
      ...localStorage,
      length: 1,
      key: (at: number) => [...storage.keys()].filter((name) => name.includes("sending"))[at],
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const send = { id: "send-1", at: 1, text: "Water the roses", handTo: null };
    storage.set(
      "clawtrate.draft-sending.engine:e0|t1|send-1",
      JSON.stringify({ ...send, chips: [], tasks: [], files: [], quotes: [] }),
    );
    await chat.change({ newEngine: { id: "engine-1", name: "homelab", was: "e0" } });
    expect(chat.notices()).toEqual([
      expect.stringMatching(/isn't the one .* doesn't have this message\.Water the roses/),
    ]);
    // Said, the engine's client takes it out.
    await chat.change({ newEngine: undefined });
    expect(chat.notices()).toHaveLength(1);
    await chat.dismiss();
    expect(chat.notices()).toEqual([]);
    await chat.end();
  });
});
