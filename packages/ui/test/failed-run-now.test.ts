// Run now on a routine's failed run, on its card in the chat and on its page under Routines, in
// place of Try again: a routine's message isn't the person's to send again. Nor is another bot's, or
// the brief a bot started its own task with.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { failedRunOffer } from "../src/routines/runnable.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const bot = { id: "ada", name: "Ada" } as Bot;
const routine = {
  id: "backup",
  botId: "ada",
  name: "Nightly backup",
  enabled: true,
  lastStatus: "error",
  lastRunAt: 10,
  runningAt: null,
} as unknown as Routine;
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true, gatewayId: "engine-a", retryTargets: true },
};
const failed: Run = {
  ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
  state: "failed",
  outcomeKnown: true,
  anchorItemId: "m1",
  startedAt: 11,
  endedAt: 12,
  error: { message: "It broke.", kind: "other" },
};

const ROUTINES = { sender: "check-in", routineId: "backup" };

/** The card of a failed run in a chat, whose message is the routine's, the person's own or `own`. */
async function drawn(
  held: Routine[],
  own: boolean | object = false,
  run = failed,
  after: object[] = [],
  on: object = {},
) {
  const asked = own === true ? {} : own || ROUTINES;
  const transcript = {
    ...emptyActivity,
    sessionKey: "chat-1",
    items: [{ id: "m1", role: "user", timestamp: 9, blocks: [], model: null, ...asked }, ...after],
    runs: [run],
    outbox: [],
    status: "ready",
  } as unknown as Transcript;
  const here = { ...connection, ...on };
  const state = {
    ...initialState,
    connection: here,
    workMachines: [],
    bots: [bot],
    accounts: {
      ...initialState.accounts,
      // Keep the ordinary failure card here. Codex and Claude have their own Set up card.
      bindings: [{ botId: bot.id, provider: "opencode", account: "opencode:opencode" }],
    },
    routines: { ...initialState.routines, routines: held, listedOn: 4 },
    transcripts: { "chat-1": transcript },
  } as unknown as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.resolve({ status: "refused", error: "Ada has no subscription." });
    },
    send: (command: BridgeCommand) => void sent.push(command),
  } as unknown as ClawtrateBridge;
  const env = {
    connection: here,
    connected: true,
    transcript,
    taskKey: "chat-1",
  } as unknown as CardEnv;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, {
          value: env,
          children: createElement(RunEnding, { run, bot, transcript, taskKey: "chat-1" }),
        }),
      }),
    );
  });
  const buttons = () => tree.root.findAll((node) => node.type === "button");
  const named = (name: string) => buttons().find((node) => textOf(node) === name);
  return {
    sent,
    names: () => buttons().map((node) => textOf(node)),
    first: () =>
      buttons()
        .filter((node) => node.props["data-variant"] === "primary")
        .map((node) => textOf(node)),
    words: () => tree.root.findAll((node) => node.type === "p").map((node) => textOf(node)),
    press: (name: string) => act(async () => (named(name)!.props.onClick as () => void)()),
    dismiss: () =>
      act(async () => {
        const close = buttons().find((node) => node.props["aria-label"] === "Dismiss this error")!;
        (close.props.onClick as () => void)();
      }),
  };
}

describe("Run now on a routine's failed run", () => {
  it("#5276: its card runs the routine, and never offers to send its message again", async () => {
    const card = await drawn([routine]);
    expect(card.names()).toContain("Run now");
    expect(card.names()).not.toContain("Try again");
    await card.press("Run now");
    expect(card.sent).toEqual([
      {
        type: "runRoutineNow",
        id: "backup",
        listedOn: 4,
        stamp: { gatewayId: "engine-a", target: connection.target },
      },
    ]);
    // Refused, it says why, and can be pressed again.
    expect(card.words()).toContain("Couldn't start a run: Ada has no subscription.");
    expect(card.names()).toContain("Run now");
  });

  it("#5276: Run now is its card's first choice only where Try again would be", async () => {
    expect((await drawn([routine])).first()).toEqual(["Run now"]);
    const error = { message: "No such model.", kind: "model-refused" as const };
    const refused = await drawn([routine], false, { ...failed, error } as Run);
    expect(refused.names()).toEqual(expect.arrayContaining(["Change model", "Run now"]));
    expect(refused.first()).toEqual([]);
  });

  it("#5276: a deleted routine's failed run has no button to run it or send it again", async () => {
    const card = await drawn([]);
    expect(card.names()).not.toContain("Run now");
    expect(card.names()).not.toContain("Try again");
  });

  it("#5276: a run a restart stopped before it began offers Run now too", async () => {
    const stopped = { ...failed, state: "stopped" as const, error: null, restarted: true };
    const card = await drawn([routine], false, stopped as Run);
    expect(card.names()).toEqual(["Run now"]);
  });

  it("#5276: leaves the button to the line of a later run the plan was used up for, in its chat", async () => {
    const skipped = { ...routine, lastStatus: "skipped" as const, lastSkip: "plan-out" as const };
    const line = (routineId: string) => [{ id: "m2", missedRun: { routineId } }];
    expect((await drawn([skipped], false, failed, line("backup"))).names()).not.toContain(
      "Run now",
    );
    expect((await drawn([skipped], false, failed, line("other"))).names()).toContain("Run now");
  });

  it("#5276: putting its card away asks the engine for nothing, as its message stays", async () => {
    const card = await drawn([routine]);
    await card.dismiss();
    expect(card.sent).toEqual([]);
  });

  it("#5276: the person's own failed message keeps Try again (the control)", async () => {
    const card = await drawn([routine], true);
    expect(card.names()).toContain("Try again");
    expect(card.names()).not.toContain("Run now");
  });

  it.each([
    ["it has run since", { lastRunAt: 20, lastStatus: "ok" as const }],
    ["it failed again since", { lastRunAt: 20 }],
    ["it runs now", { runningAt: 20 }],
    ["it is another person's", { cantReword: true as const }],
  ])("#5276: isn't offered once %s", (_, change) => {
    expect(failedRunOffer("backup", 11, [{ ...routine, ...change }], connection)).toBeNull();
  });

  it("#5276: stays when the routine was only skipped since, and needs the right to run it", () => {
    const skipped = { ...routine, lastRunAt: 20, lastStatus: "skipped" as const };
    expect(failedRunOffer("backup", 11, [skipped], connection)).toBe(skipped);
    expect(failedRunOffer("backup", 11, [routine], { ...connection, canManage: false })).toBeNull();
  });
});

describe("what the person said into a run that a routine or another bot began", () => {
  const SEND = "Send your message again";
  const CHECK = "Check what this routine did before you send it again.";
  /** The card of such a run, given `count` messages of the person's, the first of them `m2`. */
  const into = (
    count: number,
    {
      asked = ROUTINES,
      run = {},
      item = {},
      on = { sendsSaidAgain: true },
    }: {
      asked?: object;
      run?: object;
      item?: object;
      on?: object;
    } = {},
  ) =>
    drawn(
      [routine],
      asked,
      { ...failed, said: { messageId: "m2", count }, ...run } as Run,
      [{ id: "m2", role: "user", timestamp: 11, blocks: [], model: null, ...item }],
      on,
    );

  it("#6288: goes again by its own press, beside Run now, and says to check first", async () => {
    const card = await into(1);
    expect(card.names()).toEqual(expect.arrayContaining(["Run now", SEND]));
    expect(card.names()).not.toContain("Try again");
    expect(card.first()).toEqual(["Run now"]);
    expect(card.words()).toContain(CHECK);
    expect(card.sent).toEqual([]);
    await card.press(SEND);
    expect(card.sent).toMatchObject([{ type: "sendAgain", key: "chat-1", messageId: "m2" }]);
  });

  it("#6288: the button says how many go", async () => {
    expect((await into(2)).names()).toContain("Send your 2 messages again");
  });

  it("#6288: beside another bot's message it names the bot to check", async () => {
    const card = await into(1, { asked: { sender: "bot" } });
    expect(card.names()).toContain(SEND);
    expect(card.names()).not.toContain("Run now");
    expect(card.words()).toContain("Check what Ada did before you send it again.");
  });

  it("#6288: a reason that says to check first is said once", async () => {
    const message = "It couldn't be saved. Check what the bot did before you send it again.";
    const card = await into(1, {
      run: { error: { message, detail: message, kind: "process-ended" } },
    });
    expect(card.names()).toContain(SEND);
    expect(card.words().filter((each) => each.includes("before you send it again"))).toEqual([
      message,
    ]);
  });

  it.each<[string, Parameters<typeof into>[1]]>([
    ["it is someone else's", { item: { from: { name: "Noor" } } }],
    ["the engine is from before", { on: {} }],
    ["this device may only read", { on: { sendsSaidAgain: true, onlyReads: true } }],
    ["this device may not write", { on: { sendsSaidAgain: true, canOperate: false } }],
    ["it went, or the run ended well", { run: { said: undefined } }],
  ])("#6288: isn't offered where %s", async (_, given) => {
    const card = await into(1, given);
    expect(card.names()).toContain("Run now");
    expect(card.names()).not.toContain(SEND);
    expect(card.words()).not.toContain(CHECK);
  });
});

describe("Try again beside a message no person wrote", () => {
  const stopped = { ...failed, state: "stopped" as const, error: null, restarted: true } as Run;
  const usedUp = { ...failed, error: { message: "Used up.", kind: "usage-limit" } } as Run;
  const neverRan = { ...failed, error: { message: "It didn't start.", kind: "not-found" } } as Run;

  it.each<[string, object]>([
    ["another bot's message", { sender: "bot" }],
    ["the bot's own brief", { sender: "bot", brief: true }],
  ])("#5682: %s has none, however its run ended", async (_, asked) => {
    for (const run of [failed, stopped, usedUp, neverRan]) {
      const own = await drawn([], true, run);
      expect(own.names()).toContain("Try again");
      const card = await drawn([], asked, run);
      expect(card.words()).not.toEqual([]);
      expect(card.names()).not.toContain("Try again");
    }
  });

  it("#5899: closing its card asks the engine for nothing, whoever wrote the message", async () => {
    for (const asked of [true, { sender: "bot" }]) {
      const card = await drawn([], asked, neverRan);
      await card.dismiss();
      expect(card.sent).toEqual([]);
      // The one line left in its place, which opens it again.
      expect(card.names()).toHaveLength(1);
    }
  });
});
