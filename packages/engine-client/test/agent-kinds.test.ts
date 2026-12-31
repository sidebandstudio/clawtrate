// What this app takes of an engine that knows more agents than the app offers: a row or a
// subscription of a kind the app doesn't offer is never listed, a bot on one stays, its account
// missing, and an agent that is there with nothing said of its sign-in reads as unknown, neither
// signed out nor missing. A turn the agent refused for one model choice carries that choice.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import { offeredBy, type Shell, type StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { importModel } from "../src/commands/bot-copy.ts";
import { MODEL_COMMANDS } from "../src/commands/models.ts";
import { foldAccounts } from "../src/fold/accounts.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { foldShell } from "../src/fold/shell.ts";
import { foldUsage, limitsOf } from "../src/fold/usage.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const READ = { gatewayId: "gw", target: 1, connectedAt: 9 };

const agentRow = (agent: string, state: string, more: Record<string, unknown> = {}) => ({
  agent,
  state,
  models: [],
  modelsListed: false,
  modelsAt: null,
  lookedAt: 1,
  canInstall: false,
  canSignIn: true,
  installCommand: null,
  signInCommand: `${agent} login`,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});
const subscription = (id: string, agent: Shell["subscriptions"][number]["agent"]) => ({
  id,
  agent,
  name: "Default",
  isDefault: id === agent,
  homeChanged: false,
  limits: null,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});
const bot = (id: string, agent: string) => ({
  id,
  name: id,
  label: null,
  picture: null,
  agent,
  model: null,
  effort: null,
  fast: false,
  permissions: "full",
  subscription: agent,
  createdAt: 1,
  status: "ready",
  failure: null,
  nameBy: null,
  previousName: null,
  renameId: null,
  commandsRev: 0,
  pictureRev: 0,
});

/**
 * A newer engine's shell: Codex unknown, Claude Code ready, OpenCode with a bot on it, and GitHub
 * Copilot, which no released build offers, with a bot on it too.
 */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [bot("ada", "codex"), bot("otto", "opencode"), bot("cora", "copilot")],
  agents: [
    agentRow("codex", "unknown"),
    agentRow("claude", "ready", { checkFailed: "timed-out" }),
    agentRow("opencode", "ready"),
    agentRow("copilot", "ready"),
  ],
  subscriptions: [
    subscription("codex", "codex"),
    subscription("claude", "claude"),
    subscription("opencode", "opencode"),
    subscription("copilot", "copilot"),
  ],
} as unknown as Shell;

it("#6441: the state says that the engine holds its runs for as long as its shell does", () => {
  const held = foldShell(initialState, { ...SHELL, runsHeld: true }, READ);
  expect(held.runsHeld).toBe(true);
  expect(foldShell(held, { ...SHELL, runsHeld: true }, READ).runsHeld).toBe(true);
  expect(foldShell(held, SHELL, READ)).not.toHaveProperty("runsHeld");
});

const folded = (): ClawtrateState => {
  const start: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, engine: true as const },
  };
  return foldAccounts(foldShell(start, SHELL, READ), SHELL, READ, 10);
};

describe("an engine that knows an agent this app doesn't offer", () => {
  it("never lists its row or its subscription", () => {
    const state = folded();
    expect(state.engineAgents?.map((each) => each.agent)).toEqual(["codex", "claude", "opencode"]);
    expect(state.accounts.accounts.map((each) => each.id)).toEqual([
      "codex:codex",
      "claude:claude",
      "opencode:opencode",
    ]);
    expect(JSON.stringify(state.accounts.models)).not.toContain("copilot");
  });

  it("keeps a bot on it, shown with its account missing", () => {
    const state = folded();
    expect(state.bots.map((each) => each.id)).toEqual(["ada", "otto", "cora"]);
    const binding = state.accounts.bindings.find((each) => each.botId === "cora");
    expect(binding).toMatchObject({ provider: "copilot", accountMissing: true });
    // OpenCode is released: from an engine that names none, its bot's account is there.
    const otto = state.accounts.bindings.find((each) => each.botId === "otto");
    expect(otto).toMatchObject({ provider: "opencode", accountMissing: false });
  });
});

describe("an engine that offers it", () => {
  const offering = { ...SHELL, offered: ["codex", "claude", "opencode", "copilot"] } as Shell;
  const start: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, engine: true as const },
  };

  it("lists its row, its subscription and its bot's account, and Usage lists it", () => {
    const state = foldAccounts(foldShell(start, offering, READ), offering, READ, 10);
    expect(state.engineAgents?.map((each) => each.agent)).toEqual([
      "codex",
      "claude",
      "opencode",
      "copilot",
    ]);
    expect(state.accounts.accounts.map((each) => each.id)).toContain("copilot:copilot");
    const binding = state.accounts.bindings.find((each) => each.botId === "cora");
    expect(binding).toMatchObject({ provider: "copilot", accountMissing: false });
    expect(
      limitsOf(offering.subscriptions, offeredBy(offering)).providers.map((each) => each.provider),
    ).toContain("copilot");
  });
});

describe("Usage, on an engine that knows an agent this app doesn't offer", () => {
  it("lists only the offered agents' subscriptions, each by its own name", () => {
    const limits = limitsOf(SHELL.subscriptions);
    expect(limits.providers.map((each) => each.provider)).toEqual(["codex", "claude", "opencode"]);
    const state = foldUsage(folded(), SHELL.subscriptions);
    const providers = state.usage?.limits?.providers ?? [];
    expect(providers.map((each) => each.provider)).toEqual(["codex", "claude", "opencode"]);
    expect(providers.every((each) => typeof each.displayName === "string")).toBe(true);
  });
});

describe("an agent's sign-in, as the app reads it", () => {
  it("is unknown when the engine says so: neither signed out nor missing", () => {
    const state = folded();
    expect(state.engineAgents?.find((each) => each.agent === "codex")?.state).toBe("unknown");
    expect(state.accounts.accounts.find((each) => each.id === "codex:codex")?.status).toBe(
      "unknown",
    );
  });

  it("carries why a look didn't finish, apart from the state the last finished one gave", () => {
    const claude = folded().engineAgents?.find((each) => each.agent === "claude");
    expect(claude).toMatchObject({ state: "ready", checkFailed: "timed-out" });
  });
});

describe("the model of a bot whose agent runs only on one chosen for its subscription", () => {
  /** What `cora`'s binding says of its model's choice, her row as `more` has it. */
  const choice = (more: Record<string, unknown>) => {
    const shell = {
      ...SHELL,
      bots: [{ ...bot("cora", "opencode"), ...more }],
    } as unknown as Shell;
    const binding = foldAccounts(initialState, shell, READ, 10).accounts.bindings[0]!;
    return [binding.model, binding.modelChoice];
  };

  it("#5230: is needed again once the bot runs on another one, and where none was chosen", () => {
    const chosen = { model: "bravo/large", modelSubscription: "opencode" };
    expect(choice(chosen)).toEqual(["bravo/large", "made"]);
    expect(choice({ ...chosen, subscription: "work" })).toEqual(["bravo/large", "needed"]);
    expect(choice({})).toEqual(["default", "needed"]);
  });

  it("#5505: the bot keeps its model and marks it until chosen on the new subscription", () => {
    const moved = {
      ...SHELL.bots.find((each) => each.agent === "opencode")!,
      model: "bravo/large",
      modelSubscription: "opencode",
      subscription: "work",
    };
    const automatic = { ...moved, id: "ada", agent: "codex" as const, model: "gpt-a" };
    const before = foldShell(initialState, { ...SHELL, bots: [moved, automatic] }, READ);
    expect(before.bots[0]).toMatchObject({ model: "bravo/large", needsModel: true });
    expect(before.bots[1]).not.toHaveProperty("needsModel");
    const chosen = { ...moved, modelSubscription: "work" };
    const after = foldShell(before, { ...SHELL, bots: [chosen, automatic] }, READ);
    expect(after.bots[0]?.model).toBe("bravo/large");
    expect(after.bots[0]).not.toHaveProperty("needsModel");
  });

  it("#5230: goes to a chat that picks it as the chat's own, and as the bot's where the bot has it", async () => {
    const chosen = { model: "bravo/large", modelSubscription: "opencode" };
    const sent = async (more: Record<string, unknown>) => {
      const payloads: unknown[] = [];
      const client = {
        bot: () => ({ ...bot("cora", "opencode"), ...chosen, ...more }),
        state: { ...initialState, connection: { ...initialState.connection, ...READ } },
        command: async (_kind: string, payload: unknown) => ({ at: payloads.push(payload) }),
      };
      await MODEL_COMMANDS.setTaskModel(
        {
          type: "setTaskModel",
          task: { key: "t1", botId: "cora", sessionId: "t1" },
          stamp: { gatewayId: READ.gatewayId, target: READ.target },
          patch: { model: "opencode/bravo/large" },
        },
        { client } as unknown as Parameters<typeof MODEL_COMMANDS.setTaskModel>[1],
      );
      return payloads;
    };
    expect(await sent({})).toEqual([{ taskId: "t1", model: null }]);
    expect(await sent({ subscription: "work" })).toEqual([{ taskId: "t1", model: "bravo/large" }]);
  });

  it("#5230: is never needed on an agent that picks one itself", () => {
    const moved = { agent: "codex", subscription: "work", model: "gpt-a" };
    expect(choice({ ...moved, modelSubscription: "codex" })).toEqual(["gpt-a", undefined]);
    expect(choice({ ...moved, model: null })).toEqual(["default", undefined]);
  });
});

describe("a turn the agent refused for one model choice", () => {
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: "t1",
    kind,
    occurredAt: 100 + sequence,
    payload,
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: { id: "t1", botId: "ada" } as never,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const ended = (payload: Record<string, unknown>, sent: Record<string, unknown> = {}) =>
    transcriptOf(
      "t1",
      applyEvents(empty, [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "Hi",
          ordinal: 1,
          startsTurn: "u1",
          ...sent,
        }),
        event("turn.began", { turnId: "u1", canSteer: false, subscriptionId: "codex" }),
        event("turn.ended", { turnId: "u1", status: "failed", ...payload }),
      ]),
      5,
    ).runs[0]?.error;

  it("names that choice on the run, and its subscription", () => {
    expect(
      ended({
        failureKind: "auth-required",
        failureMessage: "Sign in to bravo.",
        failureChoice: "bravo/small",
      }),
    ).toEqual({
      message: "Sign in to bravo.",
      kind: "auth-required",
      choice: "bravo/small",
      subscription: "codex",
    });
  });

  it("names a refused model on the run, with its program's own words", () => {
    expect(
      ended({
        failureKind: "model-refused",
        failureMessage: "The agent would not run this model or effort.",
        failureChoice: "bravo/large",
        failureDetail: "model 'bravo/large' is not available",
      }),
    ).toEqual({
      message: "The agent would not run this model or effort.",
      kind: "model-refused",
      choice: "bravo/large",
      detail: "model 'bravo/large' is not available",
      subscription: "codex",
    });
  });

  it("#5230: names the computer a missing or signed-out agent, or a refused model, was on, when it was another one", () => {
    const there = { worksOn: "m1" };
    for (const failureKind of ["not-found", "not-signed-in", "model-refused"]) {
      const failed = { failureKind, failureMessage: "No." };
      expect(ended(failed, there)).toMatchObject({ kind: failureKind, worksOn: "m1" });
      expect(ended(failed)).not.toHaveProperty("worksOn");
    }
    expect(ended({ failureKind: "other", failureMessage: "No." }, there)).not.toHaveProperty(
      "worksOn",
    );
  });

  it("#6186: keeps that a program which ended may have the message, as the engine's line to go by", () => {
    const line =
      "Claude Code stopped before Clawtrate could tell whether Ada got this. Check what Ada did before you send it again.";
    const failed = { failureKind: "process-ended", failureMessage: line };
    expect(ended({ ...failed, failureDetail: line })).toMatchObject({
      message: line,
      detail: line,
    });
    expect(ended(failed)).not.toHaveProperty("detail");
  });

  it("#4332: keeps the program's own words beside the engine's line for a conversation too long", () => {
    const line = "This conversation is too long for Codex to go on.";
    const said = "Codex ran out of room in the model's context window.";
    expect(ended({ failureKind: "other", failureMessage: line, failureDetail: said })).toEqual({
      message: line,
      kind: "other",
      detail: said,
      subscription: "codex",
    });
  });

  it("#4320: marks a run a rule of its bot's stopped, and no other failure", () => {
    const line =
      "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on.";
    const stopped = { failureMessage: line, failureDetail: line, failureChoice: "rules" };
    expect(ended({ failureKind: "other", ...stopped })).toEqual({
      message: line,
      kind: "other",
      rules: true,
      detail: line,
      subscription: "codex",
    });
    expect(ended({ failureKind: "busy", ...stopped })).not.toHaveProperty("rules");
    expect(
      ended({ failureKind: "other", ...stopped, failureChoice: "bravo/small" }),
    ).not.toHaveProperty("rules");
  });

  it("#7196: a failed run keeps the model window as well as the reason and reset", () => {
    const limit = {
      failureMessage: "Limit reached",
      failureChoice: "seven_day_sonnet",
      resetsAt: 1_000,
    };
    expect(ended({ failureKind: "usage-limit", ...limit })).toMatchObject({
      message: limit.failureMessage,
      kind: "usage-limit",
      choice: limit.failureChoice,
      resetsAt: 1_000,
    });
    expect(ended({ failureKind: "other", ...limit })).not.toHaveProperty("choice");
    expect(
      ended({ failureKind: "usage-limit", ...limit, failureChoice: "seven_day_unknown" }),
    ).not.toHaveProperty("choice");
  });

  it("#7556: a limit on another computer keeps its reset without naming this computer’s plan", () => {
    const limit = { failureKind: "usage-limit", failureMessage: "Limit reached.", resetsAt: 2_000 };
    const error = {
      message: limit.failureMessage,
      kind: limit.failureKind,
      resetsAt: limit.resetsAt,
    };
    expect(ended(limit, { worksOn: "m1" })).toEqual(error);
    expect(ended(limit)).toEqual({ ...error, subscription: "codex" });
  });

  it("#5467: marks a run its agent's own free models stopped, with the time they go on, and no other", () => {
    const line = "OpenCode's free models are used up for now.";
    const limit = { failureMessage: line, failureChoice: "free-models", resetsAt: 1_000 };
    expect(ended({ failureKind: "usage-limit", ...limit })).toEqual({
      message: line,
      kind: "usage-limit",
      resetsAt: 1_000,
      free: true,
      subscription: "codex",
    });
    expect(ended({ failureKind: "other", ...limit })).not.toHaveProperty("free");
    expect(
      ended({ failureKind: "usage-limit", ...limit, failureChoice: "bravo/small" }),
    ).not.toHaveProperty("free");
  });

  it("keeps an untyped refusal's words, for that turn and subscription, with no choice", () => {
    expect(
      ended({
        failureKind: "other",
        failureMessage: "The provider refused this request.",
        failureChoice: "bravo/small",
      }),
    ).toEqual({
      message: "The provider refused this request.",
      kind: "other",
      subscription: "codex",
    });
  });
});

describe("a bot brought in from a file, on an engine that knows an agent it doesn't offer", () => {
  it("runs on the first offered agent's subscription, never that agent's", () => {
    const client = {
      subscriptions: () => [subscription("copilot", "copilot"), subscription("claude", "claude")],
      offers: offeredBy({ offered: ["codex", "claude", "opencode"] }),
      state: folded(),
    } as unknown as Parameters<typeof importModel>[0];
    expect(importModel(client, null, null)?.agent).toBe("claude");
    expect(importModel(client, "codex/gpt-a", null)).toBeNull();
    const none = { ...client, subscriptions: () => [subscription("copilot", "copilot")] };
    expect(importModel(none as typeof client, null, null)).toBeNull();
  });

  it("#7411: a file without a model uses a ready starting subscription or waits", () => {
    const codex = subscription("codex", "codex");
    const claude = subscription("claude", "claude");
    const work = { ...subscription("work", "claude"), startsHere: true as const };
    const choose = (subscriptions: Shell["subscriptions"]) => {
      const shell = { ...SHELL, subscriptions };
      const client = {
        subscriptions: () => subscriptions,
        offers: offeredBy(shell),
        state: foldAccounts(folded(), shell, READ, 10),
      } as unknown as Parameters<typeof importModel>[0];
      return importModel(client, null, null);
    };
    const missing = { ...codex, state: "not-found" as const };
    const ready = { ...claude, state: "ready" as const };
    expect(choose([missing, ready])).toMatchObject({ agent: "claude", model: null });
    expect(choose([missing, ready, { ...work, state: "not-signed-in" }])).toBeNull();
    expect(choose([missing, ready, { ...work, state: "ready" }])?.agent).toBe("claude");
  });

  it("runs on it once the engine offers it", () => {
    const client = {
      subscriptions: () => [subscription("opencode", "opencode"), subscription("claude", "claude")],
      offers: offeredBy({ offered: ["codex", "claude", "opencode"] }),
      state: folded(),
    } as unknown as Parameters<typeof importModel>[0];
    expect(importModel(client, null, null)?.agent).toBe("opencode");
    expect(importModel(client, "opencode/bravo", null)?.agent).toBe("opencode");
  });
});

describe("what the engine offers", () => {
  it("is what its shell lists of the kinds this app knows; from an engine before it, the released ones", () => {
    expect(offeredBy({ offered: ["codex", "opencode", "newer"] as never })("opencode")).toBe(true);
    expect(offeredBy({ offered: ["codex", "opencode", "newer"] as never })("newer")).toBe(false);
    expect(offeredBy({ offered: ["codex"] })("claude")).toBe(false);
    expect(offeredBy({})("claude")).toBe(true);
    expect(offeredBy({})("opencode")).toBe(true);
    expect(offeredBy({})("kiro")).toBe(true);
    expect(offeredBy({})("copilot")).toBe(false);
  });
});
