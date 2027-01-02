// A first message that the account Claude Code is signed in with can't send for want of a paid plan
// (#7464): who sees the way on, which program it names, and that nothing moves or is sent before the
// person's own press. Everybody who may have a paid plan sees the card as it was.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BotBinding,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { NO_PLAN_WORDS } from "../src/bots/no-plan.ts";
import { setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { setAgentsPageHandler } from "../src/setup/agents-page.ts";
import {
  act,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const ENDED = 100;
const account = (provider: string, more: Partial<GatewayAccount> = {}) =>
  ({
    ...{ id: `${provider}:${provider}`, provider, subscription: provider, label: "Default" },
    ...{ type: null, status: "ok", expiresAt: null, kind: "subscription", made: null },
    ...{ keptBy: null, logoutSupported: false },
    ...more,
  }) as GatewayAccount;
const agent = (name: EngineAgent["agent"], more: Partial<EngineAgent> = {}) =>
  ({
    ...{ agent: name, state: "ready", canInstall: true, canSignIn: true, lookedAt: ENDED + 1 },
    ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
    ...{ lastSignIn: null },
    ...more,
  }) as EngineAgent;

/** Claude Code with no paid plan named, as the engine says it, and Codex that isn't signed in. */
const UNPAID = account("claude", { namesNoPaidPlan: true });
const OUT = [
  account("codex", { status: "missing" }),
  agent("codex", { state: "not-signed-in" }),
] as const;
const FREE = [
  account("opencode", { freeModels: "offered" }),
  agent("opencode", { state: "unknown", freeModels: "offered" }),
] as const;
const priced = (price: "free" | "paid") =>
  ({ id: "opencode/one", name: "One", provider: "opencode", price }) as never;

interface Facts {
  claude?: GatewayAccount;
  look?: Partial<EngineAgent>;
  others?: readonly (readonly [GatewayAccount, EngineAgent])[];
  models?: never[];
  run?: Partial<Run>;
  /** A reply of the bot's that this run left. */
  replied?: boolean;
  bot?: Partial<Bot>;
  canManage?: boolean;
  /** What the bot runs on now. */
  on?: string;
  retryTargets?: boolean;
  sendsAsRun?: boolean;
  removedApp?: string;
  via?: "slack" | "discord";
}

const trees: Renderer[] = [];
afterEach(async () => {
  for (const tree of trees.splice(0)) await act(async () => tree.unmount());
});

async function card(first: Facts = {}) {
  const stateOf = (facts: Facts): ClawtrateState => {
    const others = facts.others ?? [OUT];
    const on = facts.on ?? UNPAID.id;
    return {
      ...initialState,
      workMachines: [],
      apps: [],
      connection: {
        ...{ ...initialState.connection, status: "connected", gatewayId: "gw", hello: 1 },
        ...{ engine: true, computer: "this Mac", canOperate: true, connectedAt: 9 },
        ...{ canManage: facts.canManage ?? true, scopes: ["read", "operate", "manage", "owner"] },
        sendsAsRun: facts.sendsAsRun ?? true,
        retryTargets: facts.retryTargets ?? true,
      },
      bots: [{ id: "pip", name: "Pip", permissions: "full", ...facts.bot }],
      engineAgents: [agent("claude", facts.look), ...others.map(([, row]) => row)],
      accounts: {
        ...{ ...initialState.accounts, status: "ready", models: facts.models ?? [] },
        accounts: [facts.claude ?? UNPAID, ...others.map(([each]) => each)],
        bindings: [
          { botId: "pip", account: on, provider: on.split(":")[0]!, model: null, effort: null },
        ] as unknown as BotBinding[],
      },
    } as unknown as ClawtrateState;
  };
  let state = stateOf(first);
  const listeners = new Set<() => void>();
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    getState: () => state,
    subscribe: (listener: () => void) => (
      listeners.add(listener),
      () => listeners.delete(listener)
    ),
    send: async () => {},
    // Never answered: what a press sends stays under way, as on a slow connection.
    invoke: (command: BridgeCommand) => (sent.push(command), new Promise(() => {})),
  } as unknown as ClawtrateBridge;
  const run = {
    ...newRun("run-1", { state: "running", origin: "local", bound: true }, ENDED - 1),
    ...{ state: "failed", outcomeKnown: true, endedAt: ENDED, anchorItemId: "m1" },
    error: { kind: "not-signed-in", message: "", subscription: "claude" },
    ...first.run,
  } as Run;
  const reply = { id: "m2", role: "assistant", runId: "run-1", blocks: [] };
  const transcript = {
    ...{ ...emptyActivity, sessionKey: "t1", status: "ready", outbox: [], error: null },
    items: [
      {
        id: "m1",
        role: "user",
        messageId: "m1",
        blocks: [],
        app: first.removedApp,
        via: first.via,
      },
      ...(first.replied ? [reply] : []),
    ],
    ...{ runs: [run], hasMore: false, live: null, loadedAt: 9 },
  } as unknown as Transcript;
  function Card() {
    const { bots, connection } = useClawtrateState();
    return createElement(RunEnding, {
      ...{ run, bot: bots[0]!, transcript, taskKey: "t1", connection },
    } as never);
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Card) }));
  });
  trees.push(tree);
  const all = (match: (node: Instance) => boolean) => tree.root.findAll(match);
  return {
    sent,
    offered: () => all((node) => node.props["data-testid"] === "no-plan").length > 0,
    text: () => drawnText(tree.root),
    buttons: () => all((node) => node.type === "button").map(textOf),
    disabled: (name: string) =>
      all((node) => node.type === "button" && textOf(node) === name)[0]?.props.disabled === true,
    sheet: () => all((node) => (node.type as unknown) === RunsOnSheet)[0]?.props,
    press: (name: string) =>
      act(async () => {
        const [button] = all((node) => node.type === "button" && textOf(node) === name);
        (button!.props.onClick as (event: object) => void)({});
      }),
    becomes: (facts: Facts) =>
      act(async () => {
        state = stateOf({ ...first, ...facts });
        for (const listener of listeners) listener();
      }),
  };
}

describe("who sees the way on without a paid plan", () => {
  it("#7464: somebody whose first message failed, once a look from after it named no paid plan", async () => {
    const at = await card();
    expect(at.offered()).toBe(true);
    expect(at.text()).toContain("Pip can't answer yet");
    expect(at.text()).toContain(
      "Claude Code didn't name a paid Claude plan for this account. It needs one to answer.",
    );
    expect((await card({ look: { state: "needs-plan" } })).offered()).toBe(true);
    // Also where Claude Code gave no reason that is known.
    const other = { kind: "other", message: "No.", subscription: "claude" };
    expect((await card({ run: { error: other } })).offered()).toBe(true);
  });

  it("#7963: a failure on another computer never borrows the Claude plan here after a move home", async () => {
    const error = { kind: "other" as const, message: "No.", subscription: "claude" };
    const at = await card({
      run: { failedOn: "air", error },
      others: [[account("codex"), agent("codex")]],
    });
    expect(at.offered()).toBe(false);
    expect(at.text()).not.toContain(NO_PLAN_WORDS.line);
    expect(at.buttons()).not.toContain("Use Codex instead");
  });

  it("#9545: a run signed out on another computer says to sign in there only while its bot is on that plan", async () => {
    const at = await card({ bot: { worksOn: "air" }, run: { failedOn: "air" } });
    expect(at.text()).toContain("Sign in to Claude Code on the other computer, then try again.");
    // On Codex there since: a sign-in to Claude Code helps nothing, and the engine refuses the press.
    await at.becomes({ on: "codex:codex", others: [[account("codex"), agent("codex")]] });
    expect(at.text()).toContain("Claude Code isn't signed in on the other computer.");
    expect(at.text()).not.toContain("then try again");
  });

  it("#7464: without an alternative, the card explains the missing plan and offers Check again and Try again", async () => {
    for (const state of ["needs-plan", "ready"] as const) {
      const at = await card({ others: [], look: { state } });
      expect(at.text()).toContain(NO_PLAN_WORDS.line);
      expect(at.buttons()).toContain("Check again");
      expect(at.buttons()).not.toContain("Sign in");
      // A plan that wasn't named may be paid for: the message goes on the same plan, once.
      await at.press("Try again");
      expect(at.sent).toMatchObject([{ asRun: "run-1" }]);
      expect(at.disabled("Try again")).toBe(true);
    }
    const error = { kind: "other" as const, message: "No.", subscription: "claude" };
    const other = await card({ others: [], run: { error } });
    expect(other.text()).toContain(NO_PLAN_WORDS.line);
    expect(other.buttons()).toEqual(["Check again", "Try again"]);
    // Also for somebody who can't check or change the plan: the message is theirs.
    const member = await card({ canManage: false });
    expect(member.text()).toContain(NO_PLAN_WORDS.line);
    expect(member.buttons()).toContain("Try again");
    expect(member.buttons()).not.toContain("Check again");
  });

  it("#7464: a named account that needs a plan uses its own check even with a paid default", async () => {
    const claude = {
      ...UNPAID,
      id: "claude:work",
      subscription: "work",
      ownSignIn: "needs-plan" as const,
      ownLookedAt: ENDED + 1,
    };
    const run = { error: { kind: "not-signed-in" as const, message: "", subscription: "work" } };
    const facts = { claude, on: claude.id, run };
    expect((await card(facts)).offered()).toBe(true);
    expect((await card({ ...facts, claude: { ...claude, ownLookedAt: ENDED } })).offered()).toBe(
      false,
    );
  });

  it.each<[string, Facts]>([
    ["the engine says nothing of a missing plan", { claude: account("claude", { plan: "pro" }) }],
    ["its engine doesn't know that yet", { claude: account("claude") }],
    ["the last look was before the message", { look: { lookedAt: ENDED - 1 } }],
    ["the look after it couldn't finish", { look: { checkFailed: "timed-out" } }],
    ["Claude Code is signed out by now", { look: { state: "not-signed-in" } }],
    ["the bot had said something", { replied: true }],
    ["the bot had begun to say something", { run: { text: "I'll" } }],
    ["a step had been done", { run: { omittedSteps: 1 } }],
    [
      "the plan is used up",
      { run: { error: { kind: "usage-limit", message: "", subscription: "claude" } } },
    ],
    [
      "Clawtrate ended the run with its own way on",
      {
        run: {
          error: { kind: "other", message: "Do this.", detail: "Do this.", subscription: "claude" },
        },
      },
    ],
    [
      "it ran on another computer",
      {
        run: {
          error: { kind: "not-signed-in", message: "", subscription: "claude", worksOn: "air" },
        },
      },
    ],
    ["it isn't known what it ran on", { run: { error: { kind: "not-signed-in", message: "" } } }],
    ["the person can't change the bot", { canManage: false }],
    ["no other program can be used or set up", { others: [] }],
  ])("#7464: the card stays as it was where %s", async (_, facts) => {
    expect((await card(facts)).offered()).toBe(false);
  });
});

describe("which program it names", () => {
  const first = async (facts: Facts) => (await card(facts)).buttons()[0];
  const codex = [account("codex"), agent("codex")] as const;

  it("#7464: the one that needs the fewest steps, Codex at a tie", async () => {
    const free = { models: [priced("free")] };
    const chosen = [account("opencode"), agent("opencode", { freeModels: "chosen" })] as const;
    const absent = [
      account("codex", { status: "not-found" }),
      agent("codex", { state: "not-found" }),
    ] as const;
    expect(await first({ ...free, others: [codex, chosen] })).toBe("Use Codex instead");
    expect(await first({ ...free, others: [OUT, chosen] })).toBe("Use OpenCode instead");
    expect(await first({ others: [OUT] })).toBe("Use Codex instead");
    expect(await first({ others: [absent] })).toBe("Use Codex instead");
  });

  it("#7464: OpenCode isn't offered before its models are chosen, whatever they cost", async () => {
    for (const models of [[], [priced("paid")], [priced("free")]] as never[][])
      expect(await first({ models, others: [OUT, FREE] })).toBe("Use Codex instead");
  });

  it("#7464: nor is one this bot can't be held to on it, or whose version runs no bot", async () => {
    const asks = [account("codex", { status: "missing", asksNotYet: true }), OUT[1]] as const;
    expect((await card({ others: [asks], bot: { permissions: "ask" } })).offered()).toBe(false);
    const old = [OUT[0], { ...OUT[1], programNeeds: "runs" } as EngineAgent] as const;
    expect((await card({ others: [old] })).offered()).toBe(false);
  });
});

describe("what a press does", () => {
  it("#7464: with a program that is ready, it opens the bot's Runs on there and sends nothing", async () => {
    const at = await card({ others: [[account("codex"), agent("codex")]] });
    await at.press("Use Codex instead");
    expect(at.sheet()).toMatchObject({ botId: "pip", to: { id: "codex:codex" } });
    expect(at.sent.map(({ type }) => type)).not.toContain("changeBotAccount");
    expect(at.sent.map(({ type }) => type)).not.toContain("sendAgain");
  });

  it("#7464: with one that needs a step, it opens its setup; the other button leads to Providers", async () => {
    const opened: unknown[] = [];
    const agents = setAgentsPageHandler((name) => opened.push(name));
    const providers = setProvidersPageHandler((id) => opened.push(id));
    const at = await card();
    expect(at.buttons()).toEqual(["Use Codex instead", "Try again", "View in Providers"]);
    await at.press("Use Codex instead");
    await at.press("View in Providers");
    expect(opened).toEqual(["codex", "claude:claude"]);
    expect(at.sent).toEqual([]);
    agents();
    providers();
  });

  it("#7464: before the bot moves, Try again sends the message once, held to the plan it ran on", async () => {
    const others = [[account("codex"), agent("codex")]] as NonNullable<Facts["others"]>;
    const at = await card({ others });
    await at.press("Try again");
    expect(at.sent).toMatchObject([{ asRun: "run-1" }]);
    expect(at.sent[0]).not.toHaveProperty("retryOn");
    expect(at.disabled("Try again")).toBe(true);
    // Where Claude Code gave no reason that is known, held to the plan and computer shown.
    const error = { kind: "other" as const, message: "No.", subscription: "claude" };
    const other = await card({ others, run: { error } });
    await other.press("Try again");
    expect(other.sent).toMatchObject([{ retryOn: { subscription: "claude", worksOn: null } }]);
    // An engine that can't hold it there offers none, and nothing asks for a new sign-in.
    const old = await card({ others, run: { error }, retryTargets: false, sendsAsRun: false });
    expect(old.buttons()).toEqual(["Use Codex instead", "View in Providers"]);
    expect(at.buttons()).not.toContain("Sign in");
  });

  it("#7464: before and after a move only Send without app sends without a removed app", async () => {
    const others = [[account("codex"), agent("codex")]] as NonNullable<Facts["others"]>;
    for (const facts of [{ others: [] }, { others }, { others, on: "codex:codex" }]) {
      const at = await card({ ...facts, removedApp: "lifts" });
      expect(at.buttons()).not.toContain("Try again");
      expect(at.sent).toEqual([]);
      await at.press("Send without app");
      expect(at.sent).toMatchObject([
        {
          withoutApp: "lifts",
          ...(facts.on
            ? { retryOn: { subscription: "codex", worksOn: null } }
            : { asRun: "run-1" }),
        },
      ]);
      expect(at.disabled("Send without app")).toBe(true);
    }
  });

  it("#7464: once the bot has moved it says so, and Try again sends the message once, on what the bot runs on now", async () => {
    const at = await card({ others: [[account("codex"), agent("codex")]] });
    await at.becomes({ others: [[account("codex"), agent("codex")]], on: "codex:codex" });
    expect(at.text()).toContain("Pip now runs on Codex.");
    expect(at.text()).not.toContain(NO_PLAN_WORDS.line);
    expect(at.sent).toEqual([]);
    await at.press("Try again");
    expect(at.sent).toHaveLength(1);
    // Never held to the subscription that couldn't send it.
    expect(at.sent[0]).not.toHaveProperty("asRun");
    expect(at.sent[0]).toMatchObject({ retryOn: { subscription: "codex", worksOn: null } });
    // Under way, it can't be sent a second time.
    expect(at.disabled("Try again")).toBe(true);
  });

  it("#7962: after a move an ordinary failure keeps its reason and retries on the named program", async () => {
    const error = {
      kind: "other" as const,
      message: "Service unavailable.",
      subscription: "claude",
    };
    const at = await card({
      run: { error, startSaid: true, reportedStartAt: ENDED - 1 },
      claude: account("claude", { plan: "pro" }),
      others: [FREE],
      on: "opencode:opencode",
    });
    expect(at.offered()).toBe(false);
    expect(at.text()).toContain(error.message);
    expect(at.text()).toContain("The bot uses OpenCode on this Mac.");
    expect(at.buttons()).toContain("Try again");
    await at.press("Try again");
    expect(at.sent).toMatchObject([{ retryOn: { subscription: "opencode", worksOn: null } }]);
    expect(at.sent[0]).not.toHaveProperty("asRun");
  });

  it("#7464: reopened between the move and the press, the app says the same and sends the same, once", async () => {
    // Drawn anew from the record alone: nothing of the card that moved the bot is left.
    const at = await card({ others: [[account("codex"), agent("codex")]], on: "codex:codex" });
    expect(at.text()).toContain("Pip now runs on Codex.");
    expect(at.buttons()).toContain("Try again");
    expect(at.buttons()).not.toContain("Use Codex instead");
    expect(at.sent).toEqual([]);
    await at.press("Try again");
    expect(at.sent).toHaveLength(1);
    expect(at.sent[0]).toMatchObject({ key: "t1" });
    expect(at.sent[0]).not.toHaveProperty("asRun");
    expect(at.sent[0]).toMatchObject({ retryOn: { subscription: "codex", worksOn: null } });
    expect(at.disabled("Try again")).toBe(true);
  });

  it("#6418: a missing plan sends the person back to Slack even on an older engine", async () => {
    const at = await card({ via: "slack", retryTargets: false, sendsAsRun: false });
    expect(at.offered()).toBe(true);
    expect(at.text()).toContain("Ask again in Slack.");
    expect(at.text()).not.toContain("Update the engine");
    expect(at.buttons()).not.toContain("Try again");
  });

  it("#6418: after a move a missing program still sends the person back to Discord", async () => {
    const at = await card({
      via: "discord",
      on: "codex:codex",
      run: { error: { kind: "not-found", subscription: "claude", message: "" } },
    });
    expect(at.text()).toMatch(/Your next message uses\s+Codex\s*\./);
    expect(at.text()).toContain("Ask again in Discord.");
    expect(at.text()).not.toContain("Update the engine");
    expect(at.buttons()).not.toContain("Try again");
  });

  it("#7860: the missing plan card asks for an update when the engine cannot retry the run", async () => {
    const at = await card({ retryTargets: false, sendsAsRun: false });
    expect(at.offered()).toBe(true);
    expect(at.text()).toContain("Update the engine to try this again.");
    expect(at.buttons()).toEqual(["Use Codex instead", "View in Providers"]);
    expect(at.sent).toEqual([]);
  });

  it("#7860: an older engine can retry on the original plan and needs an update after a move", async () => {
    const error = { kind: "other" as const, message: "No.", subscription: "claude" };
    const at = await card({
      others: [[account("codex"), agent("codex")]],
      retryTargets: false,
      run: { error },
    });
    const update = "Update the engine to try this again.";
    expect(at.buttons()).toContain("Try again");
    expect(at.text()).not.toContain(update);
    await at.becomes({ on: "codex:codex" });
    expect(at.text()).toContain("Pip now runs on Codex.");
    expect(at.text()).toContain(update);
    expect(at.buttons()).not.toContain("Try again");
    expect(at.sent).toEqual([]);
    await at.becomes({ on: UNPAID.id });
    expect(at.text()).not.toContain(update);
    await at.press("Try again");
    expect(at.sent).toMatchObject([{ asRun: "run-1" }]);
    expect(at.sent[0]).not.toHaveProperty("retryOn");
  });

  it("#7464: the new plan stays named without Try again on an engine that cannot check the destination", async () => {
    const at = await card({
      others: [[account("codex"), agent("codex")]],
      on: "codex:codex",
      retryTargets: false,
    });
    expect(at.text()).toContain("Pip now runs on Codex.");
    expect(at.buttons()).not.toContain("Try again");
    expect(at.sent).toEqual([]);
  });

  it("#7464: a run that failed on a paid plan keeps its Try again held to the plan it ran on", async () => {
    const others = [[account("codex"), agent("codex")]] as NonNullable<Facts["others"]>;
    const at = await card({ claude: account("claude", { plan: "pro" }), ...{ others } });
    expect(at.offered()).toBe(false);
    await at.press("Try again");
    expect(at.sent.at(-1)).toMatchObject({ asRun: "run-1" });
  });
});
