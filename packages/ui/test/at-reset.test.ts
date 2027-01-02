// The person's message that stopped on a used-up plan, sent again at its reset: the button on the
// used-up card, the waiting line with Cancel, and what the chat says after.
import "./english-times.ts";
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BotWeek,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Run,
  type Transcript,
  type WeekLimit,
} from "@clawtrate/core";
import {
  earlierFrom,
  fromSnapshot,
  withEarlier,
  type EarlierPage,
} from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const NOW = new Date(2026, 11, 14, 18, 0).getTime();
const RESET = new Date(2026, 11, 14, 19, 20).getTime();
const bot = { id: "ada", name: "Ada" } as Bot;
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{
    canOperate: true,
    canManage: true,
    sendsAtReset: true,
    retryTargets: true,
    gatewayId: "engine-a",
  },
};
const error = {
  message: "Used up.",
  ...{ kind: "usage-limit" as const, resetsAt: RESET, subscription: "claude" },
};
const failed: Run = {
  ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
  ...{ state: "failed", outcomeKnown: true, anchorItemId: "m1" },
  ...{ startedAt: NOW - 2_000, endedAt: NOW - 1_000, error },
} as Run;

type Given = {
  run?: Partial<Run>;
  on?: Partial<ConnectionState>;
  item?: object;
  later?: Run[];
  now?: number;
  refuse?: string | Error;
  /** Another plan the bot can move to, and whether it has. */
  other?: "there" | "moved";
  /** Moved to another program after the limit. */
  instead?: true;
  /** The bot's weekly limit, and its week as the engine counts it; null for one not read. */
  limit?: WeekLimit | null;
  /** Until when the plan is marked used up, where that isn't `RESET`. */
  until?: number | null;
  /** The plan isn't marked used up any more. */
  back?: boolean;
  /** The bot's chats whose message waits for a reset. */
  waiting?: string[];
  week?: Partial<BotWeek> | null;
  /** On OpenCode, its free models used up: the model its bot has now, and the chat's own if any. */
  openCode?: { model: string; chats?: string };
  /** The chat as the engine client made it, in place of the one here: its run `runId` is drawn. */
  chat?: { transcript: Transcript; runId: string };
};

/** How the run ended, as the chat draws it, at `now`. */
async function drawn(given: Given = {}) {
  const {
    run: more,
    on,
    item,
    later = [],
    now = NOW,
    refuse,
    other,
    limit,
    back,
    until = RESET,
    waiting = [],
    week = null,
    openCode,
    chat,
  } = given;
  vi.useFakeTimers({ now });
  onTestFinished(() => void vi.useRealTimers());
  const free = openCode && { error: { ...error, subscription: "opencode", free: true as const } };
  const run =
    chat?.transcript.runs.find(({ id }) => id === chat.runId) ??
    ({ ...failed, ...free, ...more } as Run);
  const mine = limit === undefined ? bot : { ...bot, weekLimit: limit };
  const here = { ...connection, ...on };
  const made = {
    ...emptyActivity,
    sessionKey: "chat-1",
    items: [{ id: "m1", role: "user", timestamp: 9, blocks: [], model: null, ...item }],
    ...{ runs: [run, ...later], outbox: [], status: "ready" },
  } as unknown as Transcript;
  const transcript = chat?.transcript ?? made;
  const agent = openCode ? "opencode" : "claude";
  const account = { id: `${agent}:${agent}`, subscription: agent, provider: agent, label: null };
  const work = {
    ...{ ...account, id: "claude:work", subscription: "work", label: "Work" },
    ...(given.instead && {
      id: "codex:codex",
      provider: "codex",
      subscription: "codex",
      label: null,
    }),
    status: "ok" as const,
  };
  let state = {
    ...initialState,
    connection: here,
    workMachines: [],
    bots: [mine],
    ...(here.apps && { apps: [] }),
    accounts: {
      ...initialState.accounts,
      accounts: [{ ...account, ...(!back && { out: { until } }) }, ...(other ? [work] : [])],
      bindings: [
        {
          ...{
            botId: "ada",
            provider: other === "moved" ? work.provider : account.provider,
            model: openCode?.model ?? "default",
          },
          account: other === "moved" ? work.id : account.id,
        },
      ],
    },
    transcripts: { "chat-1": transcript },
    tasksByBot: {
      ada: [...new Set([...waiting, ...(openCode?.chats ? ["chat-1"] : [])])].map((key) => ({
        ...{ key, botId: "ada" },
        ...(waiting.includes(key) && { waitsForReset: true }),
        ...(key === "chat-1" && openCode?.chats && { modelOverride: `opencode/${openCode.chats}` }),
      })),
    },
  } as unknown as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      if (command.type === "readBotWeek")
        return week === null ? Promise.reject(new Error("Away.")) : Promise.resolve(week);
      sent.push(command);
      return refuse
        ? Promise.reject(typeof refuse === "string" ? new Error(refuse) : refuse)
        : Promise.resolve();
    },
    send: () => {},
  } as unknown as ClawtrateBridge;
  const env = { connection: here, connected: true, transcript, taskKey: "chat-1" };
  const ending = (run: Run) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardEnvContext.Provider, {
        value: env as unknown as CardEnv,
        children: createElement(RunEnding, {
          ...{ run, bot: mine, taskKey: "chat-1" },
          transcript: chat ? transcript : { ...transcript, runs: [run, ...later] },
        }),
      }),
    });
  /** The buttons focus went to, by their test ids. */
  const focused: unknown[] = [];
  const createNodeMock = ({ props }: { props: Record<string, unknown> }) => ({
    focus: () => void focused.push(props["data-testid"]),
    querySelector: () => null,
    hasAttribute: () => false,
    dataset: {},
    getClientRects: () => [],
    showModal: () => {},
    close: () => {},
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(ending(run), { createNodeMock });
  });
  const buttons = () => tree.root.findAll((node) => node.type === "button");
  const spaced = (text: string) => text.replace(/\s/gu, " ");
  return {
    ...{ sent, focused },
    moveAgain: () =>
      act(async () => {
        const third = { ...work, id: "claude:third", subscription: "third", label: "Studio" };
        state = {
          ...state,
          accounts: {
            ...state.accounts,
            accounts: [...state.accounts.accounts, { ...state.accounts.accounts[1]!, ...third }],
            bindings: state.accounts.bindings.map((binding) => ({ ...binding, account: third.id })),
          },
        };
        tree.update(ending({ ...run }));
      }),
    /** The engine's record of the run changes. */
    becomes: (more: Partial<Run>) => act(async () => tree.update(ending({ ...run, ...more }))),
    names: () => buttons().map((node) => spaced(textOf(node))),
    /** What the card says of the bot's weekly limit, before or after. */
    ofWeek: () =>
      tree.root
        .findAll((node) =>
          ["week-outlasts", "week-refusal"].includes(String(node.props["data-testid"])),
        )
        .map((node) => spaced(textOf(node))),
    words: () => tree.root.findAll((node) => node.type === "p").map((node) => spaced(textOf(node))),
    status: () =>
      tree.root
        .findAll((node) => node.type === "span" && node.props.role === "status")
        .map((node) => spaced(textOf(node))),
    press: (name: string) =>
      act(async () => {
        const button = buttons().find(
          (node) => spaced(textOf(node)) === name || node.props["aria-label"] === name,
        )!;
        (button.props.onClick as () => void)();
      }),
  };
}

const TRY = "Try again at 7:20 PM, if this Mac is awake";
const TRYING = "Trying again at 7:20 PM, if this Mac is awake";
const CLOSE = "Dismiss this error";

/**
 * A chat of two messages in the engine's record, the last run of which stopped on its plan's limit,
 * as the app has it with its newest message alone and then with the one before.
 */
function paged(how: "sent-ahead" | "clock-back", withOrder = true) {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  let at = NOW - 60_000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    at += 1;
    const { receipt, events } = record.commit({ id: randomUUID(), kind, payload, at });
    expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
    return events;
  };
  const send = (text: string) => {
    const { payload } = commit("message.send", { taskId, text })[0]!;
    return { messageId: String(payload.messageId), turnId: String(payload.startsTurn) };
  };
  const begin = (turnId: string) =>
    commit("turn.begin", { turnId, canSteer: false, subscriptionId: "claude" });
  const first = send("One");
  let runId = first.turnId;
  if (how === "sent-ahead") {
    const ahead = send("Two");
    commit("queued.send-now", { messageId: ahead.messageId });
    const why = { failureMessage: "It can't start." };
    commit("turn.end", { turnId: ahead.turnId, status: "failed", ...why });
  } else {
    begin(first.turnId);
    commit("turn.end", { turnId: first.turnId, status: "finished" });
    at -= 1000;
    runId = send("Two").turnId;
  }
  begin(runId);
  const failure = { failureKind: "usage-limit", failureMessage: "Used up.", resetsAt: RESET };
  commit("turn.end", { turnId: runId, status: "failed", ...failure });

  const { task, ...snapshot } = record.snapshot(taskId, 1);
  const newest = fromSnapshot({ t: "task.snapshot", taskId, ...snapshot, task: task ?? null });
  const read = { taskId, before: earlierFrom(newest), limit: 1 };
  const { value } = record.readers()["task.history"]!(read) as { value: EarlierPage };
  if (!withOrder) delete value.order;
  const all = withEarlier(newest, value);
  expect([newest.messages.length, all.messages.length]).toEqual([1, 2]);
  return { transcript: transcriptOf(taskId, all, NOW, undefined, [], {}), runId };
}

describe("how many messages Try again sends", () => {
  const on = { sendsRunAgain: true };
  const broke = { message: "It broke.", kind: "process-ended" as const };
  const cards: [string, Given][] = [
    ["used-up card, for the reset", {}],
    ["used-up card, once its bot moved", { other: "moved" }],
    ["failed card", { run: { error: broke } }],
    ["note of a restart", { run: { state: "stopped", error: null, restarted: true } }],
  ];

  it.each(cards)("#6185: stands by the button of the %s, for more than one", async (_, given) => {
    const card = (sendsAgain?: number, engine: Partial<ConnectionState> = on) =>
      drawn({ ...given, on: engine, run: { ...given.run, ...(sendsAgain && { sendsAgain }) } });
    expect((await card(3)).words()).toContain("Try again sends all 3 messages from this run.");
    expect((await card(2)).words()).toContain("Try again sends both messages from this run.");
    expect((await card()).words().join(" ")).not.toContain("messages from this run");
    // An engine from before sends the first alone.
    expect((await card(3, {})).words().join(" ")).not.toContain("messages from this run");
  });

  it("#6185: isn't said while it waits, once it went again, or where nothing can be sent", async () => {
    for (const given of [
      { run: { atReset: { at: RESET, state: "waiting" as const } } },
      { run: { error: broke, sentAgain: true as const } },
      { run: { error: broke }, item: { sender: "bot" } },
    ]) {
      const card = await drawn({ ...given, on, run: { ...given.run, sendsAgain: 3 } });
      expect(card.names()).not.toContain("Try again");
      expect(card.words().join(" ")).not.toContain("messages from this run");
    }
  });
});

describe("a message sent again at its plan's reset", () => {
  it.each([
    ["was sent behind one that never began", () => paged("sent-ahead")],
    ["came after the clock was set back", () => paged("clock-back")],
    ["came after the clock was set back, on an older engine", () => paged("clock-back", false)],
  ])(
    "#6412: the card still offers it once earlier messages load, when its run %s",
    async (_, of) => {
      const card = await drawn({ chat: of() });
      expect(card.names()).toContain(TRY);
      await card.press(TRY);
      expect(card.sent).toMatchObject([{ type: "sendAtReset" }]);
    },
  );

  it("#5276: the used-up card offers it, and a press sends no message now", async () => {
    const card = await drawn();
    expect(card.names()).toEqual([TRY, "View in Providers"]);
    await card.press(TRY);
    expect(card.sent).toEqual([{ type: "sendAtReset", key: "chat-1", runId: "run-1" }]);
  });

  it("#5276: while it waits, it says until when, with Cancel in place of the button", async () => {
    const card = await drawn({ run: { atReset: { at: RESET, state: "waiting" } } });
    expect(card.status()).toEqual([TRYING]);
    expect(card.names()).toEqual(["Cancel", "View in Providers"]);
    await card.press("Cancel");
    expect(card.sent).toEqual([
      { type: "sendAtReset", key: "chat-1", runId: "run-1", cancel: true },
    ]);
  });

  it("#5899: with its card closed, the line in its place still says when it goes", async () => {
    // Recorded before turns named their subscription: the ordinary card, which can be closed.
    const { subscription: _, ...unnamed } = error;
    const waiting = { error: unnamed, atReset: { at: RESET, state: "waiting" as const } };
    const card = await drawn({ run: waiting });
    expect(card.names()).toContain("Cancel");
    await card.press(CLOSE);
    expect(card.sent).toEqual([]);
    expect(card.names()).toEqual([
      expect.stringMatching(/. · Trying again at 7:20 PM, if this Mac is awake$/),
    ]);
  });

  it("#7860: after leaving a used-up plan an older engine needs an update to retry", async () => {
    const card = await drawn({ other: "moved", on: { retryTargets: false, sendsAsRun: true } });
    expect(card.names()).not.toContain("Try again");
    expect(card.words()).toContain("Update the engine to try this again.");
    expect(card.sent).toEqual([]);
  });

  it("#7417: after Use Codex instead, Try again names Codex, and an older engine gets none", async () => {
    const moved = { other: "moved", instead: true } as const;
    const card = await drawn(moved);
    expect(card.words()).toContain("Ada now runs on Codex.");
    expect(card.sent).toEqual([]);
    await card.press("Try again");
    expect(card.sent).toMatchObject([{ retryOn: { subscription: "codex", worksOn: null } }]);
    const old = await drawn({ ...moved, on: { retryTargets: false } });
    expect(old.words()).toContain("Ada now runs on Codex.");
    expect(old.names()).not.toContain("Try again");
  });

  it("#7395: Try again names the bot's plan and computer, and isn't there on an engine that can't check them", async () => {
    const card = await drawn({ other: "moved", refuse: "The setup changed." });
    await card.press("Try again");
    expect(card.sent).toMatchObject([{ retryOn: { subscription: "work", worksOn: null } }]);
    await card.moveAgain();
    expect(card.words().join(" ")).toContain("Studio");
    expect(card.words().join(" ")).toContain("The setup changed.");
    expect(card.sent).toHaveLength(1);
    await card.press("Try again");
    expect(card.sent[1]).toMatchObject({ retryOn: { subscription: "third", worksOn: null } });
    const old = await drawn({ other: "moved", on: { retryTargets: false } });
    expect(old.names()).not.toContain("Try again");
  });

  it("#5276: a move to another plan can be made while it waits; then nothing waits and Try again stands", async () => {
    const atReset = { at: RESET, state: "waiting" as const };
    const waits = await drawn({ run: { atReset }, other: "there" });
    const move = waits.names().find((name) => name.startsWith("Move to"))!;
    expect(waits.names()).toEqual(["Cancel", move, "View in Providers"]);
    await waits.press(move);
    expect(waits.sent).toMatchObject([{ type: "changeBotAccount", account: "claude:work" }]);
    // The engine's record says then that nothing waits (`retry.test.ts`).
    const moved = await drawn({ other: "moved" });
    expect(moved.status()).toEqual([]);
    expect(moved.names()).toEqual(["Try again"]);
  });

  it("#7387: after a plan change the used-up card asks before sending without a removed app", async () => {
    const moved = await drawn({ other: "moved", on: { apps: true }, item: { app: "lifts" } });
    expect(moved.names()).toEqual(["Send without app"]);
    expect(moved.sent).toEqual([]);
    await moved.press("Send without app");
    expect(moved.sent).toMatchObject([
      { key: "chat-1", withoutApp: "lifts", retryOn: { subscription: "work", worksOn: null } },
    ]);
  });

  it.each([
    ["its bot's", { model: "bravo/small" }],
    ["the chat's own", { model: "opencode/pickle-free", chats: "bravo/small" }],
  ])(
    "#5634: with another provider's model chosen, %s, the message can go now, once and only when pressed",
    async (_, openCode) => {
      const card = await drawn({ openCode });
      expect(card.names()).toEqual(["Try again", TRY, "View in Providers"]);
      expect(card.sent).toEqual([]);
      await card.press("Try again");
      expect(card.sent).toMatchObject([{ type: "retryNotRun", key: "chat-1", runId: "run-1" }]);
    },
  );

  it.each(["Try again", TRY])("#5634: beside each other, a refused %s says why", async (name) => {
    const card = await drawn({ openCode: { model: "bravo/small" }, refuse: "Not now." });
    await card.press(name);
    expect(card.words()).toContain("Not now.");
  });

  it("#5634: it can go now while it waits for the reset too", async () => {
    const atReset = { at: RESET, state: "waiting" as const };
    const card = await drawn({ run: { atReset }, openCode: { model: "bravo/small" } });
    expect(card.names()).toEqual(["Cancel", "Try again", "View in Providers"]);
    await card.press("Try again");
    expect(card.sent).toMatchObject([{ type: "retryNotRun", key: "chat-1", runId: "run-1" }]);
  });

  it.each([
    ["one of its free models", { model: "opencode/other-free" }],
    ["a free one in this chat", { model: "bravo/small", chats: "opencode/pickle-free" }],
    ["none", { model: "default" }],
  ])("#5634: with %s chosen, it can only go at the reset", async (_, openCode) => {
    expect((await drawn({ openCode })).names()).toEqual([TRY, "View in Providers"]);
  });

  it("#5276: a refused press says the engine's words, and stays", async () => {
    const card = await drawn({ refuse: "That limit has no reset still to come." });
    await card.press(TRY);
    expect(card.words()).toContain("That limit has no reset still to come.");
    expect(card.names()).toContain(TRY);
  });

  it.each<[string, Given]>([
    ["no reset time is known", { run: { error: { message: "Used up.", kind: "usage-limit" } } }],
    ["the reset has passed", { now: RESET + 1 }],
    ["the engine can't", { on: { sendsAtReset: false } }],
    ["this device may only read", { on: { canOperate: false } }],
    ["something was said since", { later: [{ ...failed, id: "run-2", state: "completed" }] }],
    ["another bot's message started it", { item: { sender: "bot" } }],
    ["it is a routine's", { item: { sender: "check-in", routineId: "backup" } }],
  ])("#5276: isn't offered where %s", async (_, given) => {
    expect((await drawn(given)).names().join()).not.toMatch(/Try again at/u);
  });

  const AGAIN = "You can try this one again at 7:20 PM.";
  const since = { later: [{ ...failed, id: "run-2" }] };

  it("#9546: an earlier message says when it can go again, and the last one, which can wait for it, doesn't", async () => {
    expect((await drawn(since)).words()).toContain(AGAIN);
    expect((await drawn()).words()).not.toContain(AGAIN);
    // Someone else's message, which doesn't wait for this person.
    expect((await drawn({ item: { notAtReset: true } })).words()).toContain(AGAIN);
    // The last one waits: the earlier one sounds no more as if it went by itself.
    const atReset = { at: RESET, state: "waiting" as const };
    const waits = await drawn({ later: [{ ...failed, id: "run-2", atReset }] });
    expect(waits.words()).toContain(AGAIN);
    expect(waits.status()).not.toContain(TRYING);
  });

  it("#9546: a reset on another day is said with its date, as the card's first line says it", async () => {
    const until = RESET + 3 * 24 * 3_600_000;
    const run = { error: { ...error, resetsAt: until } };
    const words = (await drawn({ ...since, run, until })).words();
    const day = /until (.*)\.$/u.exec(words[0]!)![1];
    expect(day).toMatch(/17/u);
    expect(words).toContain(`You can try this one again at ${day}.`);
  });

  it("#9546: nothing is said of a time that isn't known, nor where there is a press or none will come", async () => {
    const unknown = { error: { message: "Used up.", kind: "usage-limit" as const } };
    for (const given of [
      { run: unknown, until: null },
      // Its bot moved: it can go now.
      { other: "moved" as const },
      { on: { canOperate: false } },
      { item: { sender: "bot" } },
      { item: { sender: "check-in", routineId: "backup" } },
      { run: { sentAgain: true } },
    ]) {
      const card = await drawn({ ...since, ...given } as Given);
      expect(card.words().join(" "), JSON.stringify(given)).not.toContain("try this one again");
    }
  });

  it("#9546: at the reset the open card changes the sentence for its Try again, which sends that message", async () => {
    const card = await drawn(since);
    expect(card.names()).not.toContain("Try again");
    await act(async () => void (await vi.advanceTimersByTimeAsync(RESET - NOW + 1000)));
    expect(card.words().join(" ")).not.toContain("try this one again");
    await card.press("Try again");
    // Its own run, not the later one's. This one never started, so its card sends it as not run.
    expect(card.sent).toMatchObject([{ type: "retryNotRun", key: "chat-1", runId: "run-1" }]);
  });

  it("#8812: isn't offered where the engine says it would refuse it, and Try again stays", async () => {
    const card = await drawn({ item: { notAtReset: true }, other: "moved" });
    expect(card.names().join()).not.toMatch(/Try again at/u);
    expect(card.names()).toContain("Try again");
    expect((await drawn({ item: { notAtReset: true } })).names()).not.toContain(TRY);
    // An engine from before says nothing, and refuses the press as it did.
    expect((await drawn()).names()).toContain(TRY);
  });

  it("#5276: past its time it still waits, with no Try again, until the engine says what became of it", async () => {
    const atReset = { at: RESET, state: "waiting" as const };
    // Also on the day after, with an engine that can't be reached.
    const away = { status: "disconnected" as const };
    for (const given of [{ now: RESET + 1 }, { now: RESET + 26 * 3_600_000, on: away }]) {
      const card = await drawn({ run: { atReset }, ...given });
      expect(card.status()).toEqual([TRYING]);
      expect(card.names()).toContain("Cancel");
      expect(card.names()).not.toContain("Try again");
    }
    const card = await drawn({ run: { atReset }, now: RESET + 1 });
    await card.becomes({ atReset: { at: RESET, state: "sent" } });
    expect(card.words()).toEqual(["Tried again at 7:20 PM"]);
  });

  it("#5276: focus goes to Cancel once it waits, and back; the status is there before it speaks", async () => {
    const card = await drawn();
    expect(card.status()).toEqual([""]);
    await card.press(TRY);
    expect(card.focused).toEqual([]);
    await card.becomes({ atReset: { at: RESET, state: "waiting" } });
    expect(card.status()).toEqual([TRYING]);
    expect(card.focused).toEqual(["cancel-at-reset"]);
    await card.press("Cancel");
    await card.becomes({});
    expect(card.focused).toEqual(["cancel-at-reset", "try-at-reset"]);
    // Asked for from another device, it takes no focus here.
    await card.becomes({ atReset: { at: RESET, state: "waiting" } });
    expect(card.focused).toHaveLength(2);
    const refused = await drawn({ refuse: "Not now." });
    await refused.press(TRY);
    expect(refused.focused).toEqual(["try-at-reset"]);
  });

  it("#5276: once it went, the first message says when, also on a later day, and no card stays", async () => {
    for (const now of [RESET + 60_000, RESET + 26 * 3_600_000]) {
      const note = await drawn({ run: { atReset: { at: RESET, state: "sent" } }, now });
      expect(note.words()).toEqual(["Tried again at 7:20 PM"]);
      expect(note.names()).toEqual([]);
    }
  });

  it("#5276: one the engine missed, or its bot couldn't run, says so with Try now", async () => {
    const now = RESET + 3_600_000;
    // Its bots run in the app, on the background engine, or on another computer.
    const inApp = { scopes: ["owner"] };
    const background = { ...inApp, backgroundEngine: { app: "on" } };
    for (const [on, why] of [
      [inApp, "Clawtrate wasn't running"],
      [background, "Clawtrate wasn't running"],
      [{ computer: "this PC" }, "Clawtrate wasn't running"],
      [{ computer: undefined }, "Clawtrate wasn't running"],
      [{ computer: "studio" }, "Clawtrate wasn't running on studio"],
    ] as const) {
      const run = { atReset: { at: RESET, state: "missed" as const } };
      const missed = await drawn({ run, now, on: on as unknown as Partial<ConnectionState> });
      expect(missed.words()).toContain(`Not tried again: ${why} at 7:20 PM.`);
      expect(missed.names()).toContain("Try now");
      expect(missed.names()).not.toContain("Try again");
    }
    const not = await drawn({ run: { atReset: { at: RESET, state: "not-sent" } }, now });
    expect(not.words()).toContain("Not tried again: Ada couldn't run at 7:20 PM.");
    expect(not.names()).toContain("Try now");
    await not.press("Try now");
    expect(not.sent).toMatchObject([{ key: "chat-1" }]);
  });

  it("#7387: one given up before its time says that it was cancelled, on both cards, and never that it was then", async () => {
    const run = { atReset: { at: RESET, state: "not-sent" as const } };
    const said = "The try at 7:20 PM was cancelled because Ada couldn't run.";
    for (const back of [false, true]) {
      const card = await drawn({ run, back });
      expect(card.words()).toContain(said);
      expect(card.words().join(" ")).not.toContain("Not tried again");
    }
    const past = await drawn({ run, now: RESET });
    expect(past.words()).toContain("Not tried again: Ada couldn't run at 7:20 PM.");
    expect(past.words()).not.toContain(said);
  });

  it("#7387: one that went late says when, and that Clawtrate wasn't running at its time", async () => {
    const triedAt = new Date(2026, 11, 15, 8, 12).getTime();
    for (const [on, why] of [
      [{ scopes: ["owner"] }, "Clawtrate wasn't running"],
      [{ computer: "studio" }, "Clawtrate wasn't running on studio"],
    ] as const) {
      const note = await drawn({
        run: { atReset: { at: RESET, state: "sent", triedAt } },
        now: triedAt + 60_000,
        on: on as unknown as Partial<ConnectionState>,
      });
      expect(note.words()).toEqual([`Tried at 8:12 AM. ${why} at 7:20 PM.`]);
      expect(note.names()).toEqual([]);
    }
  });

  it("#7387: the words before the press and while it waits name the computer that has to be awake", async () => {
    const on = { computer: "studio" };
    expect((await drawn({ on })).names()).toContain("Try again at 7:20 PM, if studio is awake");
    const waits = await drawn({ on, run: { atReset: { at: RESET, state: "waiting" } } });
    expect(waits.status()).toEqual(["Trying again at 7:20 PM, if studio is awake"]);
  });

  it("#7448: Move to says before the press that another chat's try ends, and nothing of this one's", async () => {
    const ends =
      "Another chat has a message waiting to be tried again. It won't be tried after this change.";
    const run = { atReset: { at: RESET, state: "waiting" as const } };
    const card = await drawn({ run, other: "there", waiting: ["chat-1", "chat-2"] });
    expect(card.words()).toContain(ends);
    const own = await drawn({ run, other: "there", waiting: ["chat-1"] });
    expect(own.words().join(" ")).not.toContain("waiting to be tried again");
    // With nowhere to move there is nothing to say.
    const stays = await drawn({ run, waiting: ["chat-1", "chat-2"] });
    expect(stays.words()).not.toContain(ends);
  });

  it("#7448: once its bot moved, the chat says that its try was cancelled, with Try now", async () => {
    const run = { atReset: { at: RESET, state: "moved" as const } };
    const said = "The try at 7:20 PM was cancelled because Ada moved.";
    const card = await drawn({ run, other: "moved" });
    expect(card.words()).toContain(said);
    expect(card.names()).toEqual(["Try now"]);
    // Past the reset, on the card it has then.
    const later = await drawn({ run, other: "moved", now: RESET + 60_000, back: true });
    expect(later.words()).toContain(said);
    expect(later.names()).toContain("Try now");
  });
});

describe("#6472: a message to go again at the reset, for a bot paused for the week", () => {
  // The run stopped on a Monday, so the pause ends on the next one.
  const FROM = new Date(2026, 11, 14).getTime();
  const MONDAY = new Date(2026, 11, 21).getTime();
  const limit: WeekLimit = { tokens: 1000, pause: true, held: true };
  const week = { from: FROM, resetsAt: MONDAY, used: 1250, unreported: 0, partly: 0 };
  const WEDNESDAY = new Date(2026, 11, 23, 12).getTime();
  const nextWeek = { ...week, from: MONDAY, resetsAt: new Date(2026, 11, 28).getTime() };
  const PAUSED =
    "Ada has reached its weekly limit across all its subscriptions and is paused until Mon, Dec 21, 12:00 AM, so it can't try again at 7:20 PM unless that limit changes.";
  const waiting = { atReset: { at: RESET, state: "waiting" as const } };
  const stopped = {
    atReset: { at: RESET, state: "not-sent" as const, week: { tokens: 1000, resetsAt: MONDAY } },
  };
  const later = RESET + 60_000;

  it("#6472: says before the press that the pause outlasts the reset, with Change limit, and still offers the press", async () => {
    const card = await drawn({ limit, week });
    expect(card.ofWeek()).toEqual([PAUSED]);
    expect(card.names()).toEqual(["Change limit", TRY, "View in Providers"]);
    await card.press(TRY);
    expect(card.sent).toEqual([{ type: "sendAtReset", key: "chat-1", runId: "run-1" }]);
    const waits = await drawn({ limit, week, run: waiting });
    expect(waits.ofWeek()).toEqual([PAUSED]);
    expect(waits.names()).toEqual(["Cancel", "Change limit", "View in Providers"]);
    // Also on the card it has once its plan isn't marked used up any more, before the reset.
    const back = await drawn({ limit, week, run: waiting, back: true });
    expect(back.ofWeek()).toEqual([`${PAUSED}Change limit`]);
  });

  it.each<[string, Pick<Given, "limit" | "week">]>([
    ["no limit", { limit: null, week }],
    ["an engine with no weekly limits", {}],
    ["one that only warns", { limit: { ...limit, pause: false }, week }],
    ["one its agent can't be held to", { limit: { ...limit, held: false }, week }],
    ["tokens left", { limit, week: { ...week, used: 999 } }],
    ["a week that turns by the reset", { limit, week: { ...week, resetsAt: RESET } }],
    ["a week not read", { limit, week: null }],
  ])("#6472: says nothing before the press with %s", async (_, given) => {
    const card = await drawn(given);
    expect(card.ofWeek()).toEqual([]);
    expect(card.names()).toEqual([TRY, "View in Providers"]);
  });

  it("#6472: someone who may not change the limit is told who can", async () => {
    const card = await drawn({ limit, week, on: { canManage: false } });
    expect(card.ofWeek()).toEqual([
      `${PAUSED} Only an Owner or a Manager can change a bot's limit.`,
    ]);
    const after = await drawn({ limit, week, run: stopped, now: later, on: { canManage: false } });
    expect(after.ofWeek()[0]).toMatch(/Only an Owner or a Manager can change a bot's limit\.$/);
    expect(after.names()).not.toContain("Send once anyway");
    expect(after.names()).not.toContain("Try again");
  });

  it("#6472: stopped by it, says so with the date, and Send once anyway sends that one past it", async () => {
    // Also before the week is read, from what the engine recorded.
    for (const read of [week, null]) {
      const card = await drawn({ limit, week: read, run: stopped, now: later });
      expect(card.ofWeek()).toEqual([
        "Not tried again at 7:20 PM. Ada has used its 1,000 tokens this week across all its subscriptions. New work can start on Mon, Dec 21, 12:00 AM.Change limitSend once anyway",
      ]);
      expect(card.words().join(" ")).not.toContain("couldn't run");
      expect(card.names()).not.toContain("Try again");
      await card.press("Send once anyway");
      expect(card.sent).toHaveLength(1);
      expect(card.sent[0]).toMatchObject({ key: "chat-1", pastWeekLimit: true });
    }
  });

  it.each<[string, Pick<Given, "limit" | "week" | "now">]>([
    ["the week turned", { limit, week, now: MONDAY }],
    ["the bot is full again in a later week", { limit, week: nextWeek, now: WEDNESDAY }],
    ["the limit was removed", { limit: null, week }],
    ["it was raised past what was used", { limit: { ...limit, tokens: 2000 }, week }],
    ["it was raised, with the week not read", { limit: { ...limit, tokens: 2000 }, week: null }],
  ])("#6472: once %s it says what stopped it then, with Try now", async (_, given) => {
    const card = await drawn({ run: stopped, now: later, ...given });
    expect(card.ofWeek()).toEqual([]);
    expect(card.words().join(" ")).toMatch(
      /Not tried again: Ada had reached its weekly limit at .*7:20 PM\./,
    );
    expect(card.names()).toContain("Try now");
  });

  it("#6472: a limit raised too little still holds it", async () => {
    const raised = { ...limit, tokens: 1100 };
    const card = await drawn({ limit: raised, week, run: stopped, now: later });
    expect(card.ofWeek()[0]).toContain(
      "Ada has used its 1,100 tokens this week across all its subscriptions.",
    );
    expect(card.names()).toContain("Send once anyway");
  });

  it("#5634: beside Try again now, Change limit leads; refused at the limit, the refusal's buttons take its place", async () => {
    const refusal = Object.assign(new Error("Ada has used its tokens this week."), {
      weekLimit: { botId: "ada", botName: "Ada", tokens: 1000, resetsAt: MONDAY, mayChange: true },
    });
    const card = await drawn({ limit, week, openCode: { model: "bravo/small" }, refuse: refusal });
    expect(card.ofWeek()).toEqual([PAUSED]);
    expect(card.names()).toEqual(["Change limit", "Try again", TRY, "View in Providers"]);
    await card.press("Try again");
    expect(card.names()).toEqual(["Change limit", "Send once anyway", TRY, "View in Providers"]);
  });

  describe.each([
    ["stopped before its bot had it", "Send again", { notGiven: true as const }],
    ["a restart stopped", "Try again", { restarted: true as const }],
  ])("#8692: a message %s, refused at the limit", (_, again, how) => {
    const refuse = Object.assign(new Error("Ada has used its tokens this week."), {
      weekLimit: { botId: "ada", botName: "Ada", tokens: 1000, resetsAt: MONDAY, mayChange: true },
    });
    const refused = async () => {
      const run = { state: "stopped" as const, error: null, ...how };
      const card = await drawn({ limit, week, run, refuse });
      expect(card.names()).toEqual([again]);
      await card.press(again);
      return card;
    };

    it("#8692: offers Send once anyway only until another device sent it", async () => {
      const card = await refused();
      for (const presses of [2, 3]) {
        expect(card.names()).toEqual(["Change limit", "Send once anyway"]);
        await card.press("Send once anyway");
        expect(card.sent).toHaveLength(presses);
        expect(card.sent.at(-1)).toMatchObject({ messageId: "m1", pastWeekLimit: true });
      }
      expect(card.ofWeek()).toHaveLength(1);
      await card.becomes({ sentAgain: true });
      expect(card.names()).toEqual([]);
      expect(card.ofWeek()).toEqual([]);
    });

    it("#8692: a limit being changed stays open as another device sends it", async () => {
      const card = await refused();
      await card.press("Change limit");
      const open = card.names().filter((name) => name !== "Send once anyway");
      expect(open.length).toBeGreaterThan(1);
      await card.becomes({ sentAgain: true });
      expect(card.names()).toEqual(open.filter((name) => name !== "Change limit"));
      expect(card.ofWeek()).toEqual([]);
    });
  });

  it("#6472: another reason is said as before, at the limit too", async () => {
    const run = { atReset: { at: RESET, state: "not-sent" as const } };
    const card = await drawn({ limit, week, run, now: later });
    expect(card.words()).toContain("Not tried again: Ada couldn't run at 7:20 PM.");
    expect(card.ofWeek()).toEqual([]);
    expect(card.names()).toContain("Try now");
  });
});
