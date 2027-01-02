// On the engine, a bot's Runs on row, the sheet that moves it, and Settings › Providers, drawn from
// the shell as the engine's client folds it: each subscription by its agent and its name or plan,
// the tightest limit and its reset, amber when signed out or nearly used up, the one new bots start
// on as the record marks it, where a removed one's bots move, and nothing drawn for what the engine
// does not say (the account's address, Sign in, Usage). Add a subscription shows only where the
// engine can start that agent's sign-in.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineAgent,
  type GatewayAccount,
  type HostInfo,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { foldUsage } from "../../engine-client/src/fold/usage.ts";
import { NAME_IN_USE, SUBSCRIPTION_NAME_MAX_CHARS } from "../../engine/src/subscriptions/record.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { AccountChoices } from "../src/bots/AccountChoices.tsx";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import {
  addRefusedWords,
  botNames,
  botsWord,
  limitLine,
  carryOnWith,
  movesTo,
  nameProblem,
  namesInLine,
  providerName,
  providerRowState,
  resetWords,
  RUNS_ON_WORDS,
  signedOutLine,
  subscriptionGroups,
  subscriptionName,
  untilWords,
  usedUpOf,
} from "../src/bots/runs-on-words.ts";
import { UsedUp } from "../src/bots/UsedUp.tsx";
import { engineState } from "../src/bots/words.ts";
import { HelpProvider } from "../src/help-context.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { Settings } from "../src/Settings.tsx";
import { toSetUp } from "../src/setup/first-run-words.ts";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";

// Drawn once on the server: a store's snapshot is its current one.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

const NOW = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  engine: true,
  retryTargets: true,
  computer: "this Mac",
};

const shellBot = (id: string, name: string, agent: string, subscription: string) => ({
  id,
  name,
  picture: null,
  agent,
  model: null,
  effort: null,
  subscription,
  createdAt: 1,
  status: "ready",
  failure: null,
  nameBy: null,
});
const sub = (id: string, agent: string, name: string, limits: unknown, startsHere = false) => ({
  id,
  agent,
  name,
  isDefault: id === agent,
  homeChanged: false,
  ...(startsHere ? { startsHere: true } : {}),
  limits,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});

/**
 * Otto on Claude Code's own (Max, 62% left), Juniper on an added Claude Code "Work" (Team, 94%
 * left), Marlow on Codex's own, signed out, and an added Codex "Side" nearly used up. New bots start
 * on Claude Code's own, none chosen, and on Codex's "Side".
 */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [
    shellBot("otto", "Otto", "claude", "claude"),
    shellBot("juniper", "Juniper", "claude", "work"),
    shellBot("marlow", "Marlow", "codex", "codex"),
  ],
  subscriptions: [
    sub(
      "claude",
      "claude",
      "Default",
      {
        windows: [
          { id: "five_hour", usedPercent: 38, resetsAt: at(134 * MIN) },
          { id: "seven_day", usedPercent: 29, resetsAt: at(3 * 24 * 60 * MIN) },
        ],
        seenAt: NOW,
      },
      true,
    ),
    sub("codex", "codex", "Default", null),
    sub("work", "claude", "Work", {
      windows: [{ id: "five_hour", usedPercent: 6 }],
      plan: "team",
      seenAt: NOW,
    }),
    sub(
      "side",
      "codex",
      "Side",
      {
        windows: [{ id: "primary", usedPercent: 88, resetsAt: at(38 * MIN), windowMinutes: 300 }],
        plan: "plus",
        seenAt: NOW,
      },
      true,
    ),
  ],
  agents: [
    { agent: "claude", state: "ready", plan: "max" },
    { agent: "codex", state: "not-signed-in" },
  ],
} as unknown as Parameters<typeof foldAccounts>[1];

const BOTS: Bot[] = ["Otto", "Juniper", "Marlow"].map((name) => ({
  id: name.toLowerCase(),
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
}));

function folded(): ClawtrateState {
  const start = { ...initialState, connection, bots: BOTS };
  const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
  return foldUsage(foldAccounts(start, SHELL, read, NOW), SHELL.subscriptions);
}

function draw(state: ClawtrateState, child: ReactElement): string {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, { bridge, children: child }),
  ).replaceAll("&#x27;", "'");
}

const byId = (state: ClawtrateState, id: string) =>
  state.accounts.accounts.find((each) => each.id === id)!;

const tab = (state: ClawtrateState, bot: Bot) =>
  draw(
    state,
    createElement(BotSettingsWithUsage, {
      bot,
      accounts: state.accounts,
      bots: BOTS,
      tasks: [],
      transcripts: {},
      connection,
      visible: true,
      announce: () => {},
      task: null,
    }),
  );

beforeAll(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("innerHeight", 900);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("a subscription's words", () => {
  it("names it by its agent and its name, the agent's own by its plan, else Default", () => {
    const state = folded();
    const all = state.accounts.accounts;
    expect(subscriptionName(byId(state, "claude:claude"), all)).toBe(
      "Your Claude plan\u00a0·\u00a0Max",
    );
    expect(subscriptionName(byId(state, "claude:work"), all)).toBe(
      "Your Claude plan\u00a0·\u00a0Work",
    );
    expect(subscriptionName(byId(state, "codex:codex"), all)).toBe(
      "Your ChatGPT plan\u00a0·\u00a0Default",
    );
    // A plan this app doesn't know is not shown, nor guessed: Default.
    const odd: GatewayAccount = { ...byId(state, "claude:claude"), plan: "self_serve_x" };
    expect(subscriptionName(odd, all)).toBe("Your Claude plan\u00a0·\u00a0Default");
    // Its plan's name given to a named one of the same agent: the agent's own is Default.
    const twin: GatewayAccount = { ...byId(state, "claude:work"), label: "Max" };
    expect(subscriptionName(byId(state, "claude:claude"), [...all, twin])).toBe(
      "Your Claude plan\u00a0·\u00a0Default",
    );
    expect(subscriptionName(twin, [...all, twin])).toBe("Your Claude plan\u00a0·\u00a0Max");
  });

  it("#4425: has its capital at a start and a small letter inside a sentence, a given name unchanged", () => {
    const state = folded();
    const all = state.accounts.accounts;
    const work: GatewayAccount = { ...byId(state, "claude:work"), label: "YOUR Work" };
    expect(subscriptionName(work, all)).toBe("Your Claude plan\u00a0·\u00a0YOUR Work");
    expect(subscriptionName(work, all, "inside")).toBe("your Claude plan\u00a0·\u00a0YOUR Work");
    const max = byId(state, "claude:claude");
    expect(subscriptionName(max, all, "inside")).toBe("your Claude plan\u00a0·\u00a0Max");
  });

  it("never breaks a name at its dot: no-break spaces on both sides", () => {
    const state = folded();
    const name = subscriptionName(byId(state, "claude:work"), state.accounts.accounts);
    expect(name).toBe("Your Claude plan\u00a0·\u00a0Work");
    expect(name).not.toMatch(/[ \t\n]·|·[ \t\n]/);
  });

  it("says the tightest limit with its reset, amber at 20% left or less", () => {
    const state = folded();
    const limits = state.usage!.limits.providers;
    expect(limitLine(byId(state, "claude:claude"), limits, NOW)).toEqual({
      text: "62% left, resets in 2 h 14 min",
      low: false,
    });
    expect(limitLine(byId(state, "claude:work"), limits, NOW)).toEqual({
      text: "94% left",
      low: false,
    });
    expect(limitLine(byId(state, "codex:side"), limits, NOW)).toEqual({
      text: "12% left, resets in 38 min",
      low: true,
    });
    // None read: nothing.
    expect(limitLine(byId(state, "codex:codex"), limits, NOW)).toBeNull();
  });

  it("#7417: an untimed limit hides a stale percentage and an expired one no longer does", () => {
    const state = folded();
    const limits = state.usage!.limits.providers;
    const account = byId(state, "claude:claude");
    expect(limitLine({ ...account, out: { until: null } }, limits, NOW)?.text).toBe(
      "Used up for now",
    );
    expect(limitLine({ ...account, out: { until: NOW } }, limits, NOW)).toEqual(
      limitLine(account, limits, NOW),
    );
  });

  it("leaves out a limit whose reset has passed: the next one sets the figure, or none does", () => {
    const state = folded();
    const limits = state.usage!.limits.providers;
    // Its five-hour window, the tightest, resets 134 minutes after NOW; its week stays.
    expect(limitLine(byId(state, "claude:claude"), limits, NOW + 135 * MIN)?.text).toMatch(
      /^71% left, resets /,
    );
    // Its only window resets 38 minutes after NOW.
    expect(limitLine(byId(state, "codex:side"), limits, NOW + 38 * MIN)).toBeNull();
  });

  it("says when it resets: minutes, hours and minutes, then the day", () => {
    expect(resetWords(NOW + 38 * MIN, NOW)).toBe("resets in 38 min");
    expect(resetWords(NOW + 242 * MIN, NOW)).toBe("resets in 4 h 02 min");
    const later = NOW + 3 * 24 * 60 * MIN;
    expect(resetWords(later, NOW)).toBe(
      `resets ${new Date(later).toLocaleDateString("en-US", { weekday: "long" })}`,
    );
    expect(resetWords(NOW - MIN, NOW)).toBeNull();
  });

  it("counts bots and says a signed-out one's bots wait", () => {
    expect([0, 1, 3].map(botsWord)).toEqual(["No bots yet", "1 bot", "3 bots"]);
    expect([0, 1, 2].map(signedOutLine)).toEqual([
      "Signed out.",
      "Signed out. Its bot waits.",
      "Signed out. Its bots wait.",
    ]);
  });

  it("names the bots on it: three at most, then how many more; none yet", () => {
    expect(botNames([])).toBe("None yet");
    expect(botNames(["Marlow"])).toBe("Marlow");
    expect(botNames(["Marlow", "Otto"])).toBe("Marlow, Otto");
    expect(botNames(["Marlow", "Otto", "Pip"])).toBe("Marlow, Otto, Pip");
    expect(botNames(["Marlow", "Otto", "Pip", "Juniper", "Scout"])).toBe(
      "Marlow, Otto, Pip and 2 more",
    );
  });

  it("refuses a name in its own words, up to the engine's own limit, which an added one carries", () => {
    const state = folded();
    const work = byId(state, "claude:work");
    expect(work.nameMax).toBe(SUBSCRIPTION_NAME_MAX_CHARS);
    // An agent's own is never renamed: it carries no limit.
    expect(byId(state, "claude:claude").nameMax).toBeUndefined();
    expect(nameProblem("   ", work.nameMax)).toBe("Give it a name.");
    expect(nameProblem("x".repeat(SUBSCRIPTION_NAME_MAX_CHARS + 1), work.nameMax)).toBe(
      `Up to ${SUBSCRIPTION_NAME_MAX_CHARS} characters.`,
    );
    expect(nameProblem(` ${"x".repeat(SUBSCRIPTION_NAME_MAX_CHARS)} `, work.nameMax)).toBeNull();
    expect(nameProblem("Studio", work.nameMax)).toBeNull();
  });

  it("leaves out an agent's own whose program isn't on the computer", () => {
    const state = folded();
    const gone = state.accounts.accounts.map((each) =>
      each.id === "codex:codex" ? { ...each, status: "not-found" } : each,
    );
    expect(subscriptionGroups(gone).map((g) => g.accounts.map((each) => each.id))).toEqual([
      ["claude:claude", "claude:work"],
      ["codex:side"],
    ]);
  });
});

describe("a bot's Runs on row", () => {
  it("shows the agent, the subscription and the tightest limit, in place of Account", () => {
    const html = tab(folded(), BOTS[0]!);
    const row = /<button[^>]*data-bs="subscription"[\s\S]*?<\/button>/.exec(html)![0];
    expect(row).toContain(
      'aria-label="Runs on, Claude Code, 62% left, resets in 2 h 14 min. Open."',
    );
    // In this order, so a narrow panel stacks them: "Runs on", what it runs on, then the limit.
    const shown = row.replace(/<span class="agent-tile[^"]*"[^>]*>.*?<\/span>/, "");
    expect(shown).toContain(
      '<span class="b-open-body b-runs-on"><span class="b-row-main"><span>Runs on</span></span>' +
        '<span class="b-open-value"><span>Claude Code</span></span>' +
        '<small class="b-runs-on-line">62% left, resets in 2 h 14 min</small></span>',
    );
    expect(html).not.toContain('aria-label="Account:');
    expect(html).not.toContain(">Account<");
  });

  it("is amber when the subscription is signed out", () => {
    const html = tab(folded(), BOTS[2]!);
    expect(html).toContain(
      '<small class="b-runs-on-line" data-tone="warn">Signed out. Its bot waits.</small>',
    );
    expect(html).toContain('aria-label="Runs on, Codex, Signed out. Its bot waits. Open."');
  });
});

describe("the sheet a bot moves from", () => {
  const sheet = (state: ClawtrateState, waitsAsSent = true) =>
    draw(
      state,
      createElement(RunsOnSheet, {
        botId: "otto",
        botName: "Otto",
        binding: state.accounts.bindings.find((each) => each.botId === "otto")!,
        accounts: state.accounts,
        connection: { ...connection, waitsAsSent },
        admin: true,
        announce: () => {},
        onClose: () => {},
      }),
    );

  it("#7945: saved names that read alike show the plan in Providers and both pickers", () => {
    const state = folded();
    const work = byId(state, "claude:work");
    const first = { ...work, label: "Café Oak", title: "Café Oak" };
    const other = {
      ...work,
      id: "claude:other",
      subscription: "other",
      label: "Cafe\u0301  Oak",
      title: "Cafe\u0301  Oak",
      plan: "max",
    };
    const list = [first, other];
    const accounts = { ...state.accounts, accounts: [byId(state, "claude:claude"), ...list] };
    const next = { ...state, accounts };
    const providers = draw(
      next,
      createElement(Settings, {
        connection,
        info,
        accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    const choices = draw(
      next,
      createElement(AccountChoices, {
        label: "Subscription",
        list,
        accounts,
        bots: BOTS,
        chosen: null,
        onChoose: () => {},
        disabled: false,
        gatewayLine: "",
        now: NOW,
        engine: { computer: "this Mac" },
      }),
    );
    const runsOn = sheet(next);
    for (const [account, plan] of [
      [first, "Team"],
      [other, "Max"],
    ] as const) {
      const name = `Your Claude plan\u00a0·\u00a0${account.label}\u00a0·\u00a0${plan}`;
      expect(providers).toContain(`class="b-choice-name">${name}</span>`);
      expect(providers).toContain(`aria-label="${name},`);
      expect(choices).toContain(`aria-label="${name}, Claude ${plan}"`);
      expect(choices).toContain(`title="${name}">${name}</span>`);
      const row = runsOn.split(`data-account="${account.id}"`)[1]!.split("</button>")[0]!;
      expect(row).toContain(`class="b-choice-name">${name}</span>`);
    }
    expect(addRefusedWords(NAME_IN_USE, "Claude Code", other.label, [first.label])).toBe(
      "You already have Claude Code\u00a0·\u00a0Café Oak.",
    );
  });

  it("#7945: with no reported plan a saved name keeps its spelling and gets no invented suffix", () => {
    const first = { ...byId(folded(), "claude:work"), label: "Red Oak", plan: "unknown" };
    const other = { ...first, id: "claude:other", subscription: "other", label: "Red  Oak" };
    expect(providerName(other, [first, other])).toBe("Your Claude plan\u00a0·\u00a0Red  Oak");
    expect(providerName(first, [first, { ...other, provider: "codex" }])).toBe(
      "Claude Code\u00a0·\u00a0Red Oak",
    );
  });

  it("F-679: the sheet marks the current subscription and says which model a change of agent uses", () => {
    const state = folded();
    const html = sheet(state);
    expect(html).toContain("Otto runs on");
    const groups = [...html.matchAll(/<h4 class="b-group"[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1]);
    expect(groups).toEqual(["Claude Code", "Codex · Uses its default model"]);
    const rows = [
      ...html.matchAll(/<button[^>]*role="radio"[^>]*aria-checked="(\w+)"[\s\S]*?<\/button>/g),
    ];
    expect(rows.map((m) => m[1])).toEqual(["true", "false", "false", "false"]);
    const text = rows.map((m) => m[0].replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
    // Its program and the name a person gave it, then its plan, then what is left.
    expect(text).toEqual([
      "|Claude Code|Claude Max · 62% left, resets in 2 h 14 min|",
      "|Claude Code\u00a0·\u00a0Work|Claude Team · 94% left|",
      "|Codex|Signed out. Its bot waits.|",
      "|Codex\u00a0·\u00a0Side|ChatGPT Plus · |12% left, resets in 38 min|",
    ]);
    expect(rows[3]![0]).toContain('<span data-tone="warn">12% left, resets in 38 min</span>');
    // Adding one is Settings' alone: the sheet has no row for it.
    expect(html).not.toContain("Add a subscription");
  });

  it("#6769: opened beside no chat, the sheet says what a change does to the next message and the conversation", () => {
    expect(sheet(folded())).toContain(
      "Otto moves from your next message. In each chat, the conversation so far goes along. Messages you already sent finish where they started.",
    );
  });

  it("#6726: the sheet says nothing of waiting messages on an engine that would move them too", () => {
    const html = sheet(folded(), false);
    expect(html).toContain(
      "Otto moves from its next run. A run that's going finishes where it started.",
    );
    expect(html).not.toContain("Messages you already sent");
  });

  it("the sheet keeps an agent whose bots can't ask here yet in sight, off and with the reason, for a bot that asks", () => {
    const state = folded();
    const on = (permissions: "ask" | "full") =>
      sheet({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, permissions } : bot)),
        accounts: {
          ...state.accounts,
          accounts: state.accounts.accounts.map((each) =>
            each.provider === "codex" ? { ...each, asksNotYet: true as const } : each,
          ),
        },
      });
    const line =
      "Asking before changes doesn't work with Codex on Windows yet. Choose another agent, or give Otto full access.";
    const side = (html: string) =>
      [...html.matchAll(/<button[^>]*role="radio"[\s\S]*?<\/button>/g)].at(-1)![0];
    expect(side(on("ask"))).toContain(line);
    expect(side(on("ask"))).toContain("disabled");
    expect(on("full")).not.toContain(line);
    expect(side(on("full"))).not.toContain("disabled");
  });

  it("#2531: the sheet of a bot whose move here hasn't ended doesn't say it moves from the next message", () => {
    const state = folded();
    const bots = state.bots.map((bot) =>
      bot.id === "otto" ? { ...bot, arriving: true as const } : bot,
    );
    const html = sheet({ ...state, bots });
    expect(html).toContain("Otto runs on");
    expect(html).not.toContain("from your next message");
  });
});

describe("Settings › Providers", () => {
  const settings = () => {
    const state = folded();
    return draw(
      state,
      createElement(Settings, {
        connection,
        info,
        accounts: state.accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {
          snapshot: null,
          localChoice: null,
          working: false,
          message: null,
          pending: null,
        } as never,
        onClose: () => {},
      }),
    );
  };

  it("F-477: is titled Providers, a row each plan with its program, plan and bots, signed in as a dot, amber signed out", () => {
    const html = settings();
    expect(html).toMatch(/<h3 id="b-section-title"[^>]*>Providers<\/h3>/);
    expect(html).toMatch(/class="b-nav-item"[^>]*>.*?<span>Providers</);
    expect(html).not.toMatch(/class="b-nav-item"[^>]*>.*?<span>Accounts</);
    const list = /data-testid="providers"[\s\S]*?<\/ul>/.exec(html)![0];
    const rows = [...list.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual([
      "Claude Code, Claude Max · 1 bot · New bots start here, Signed in. Open.",
      "Claude Code\u00a0·\u00a0Work, Claude Team · 1 bot. Open.",
      "Codex, Signed out. Its bot waits. Open.",
      "Codex\u00a0·\u00a0Side, ChatGPT Plus · No bots yet · New bots start here. Open.",
    ]);
    expect(list).toContain('<span data-tone="warn">Signed out. Its bot waits.</span>');
  });

  it("names an agent's own login with no plan by its agent, its line just its bots", () => {
    const state = folded();
    const noPlan = state.accounts.accounts.map((each) =>
      each.id === "claude:claude" ? { ...each, plan: undefined } : each,
    ) as GatewayAccount[];
    const html = draw(
      { ...state, accounts: { ...state.accounts, accounts: noPlan } },
      createElement(Settings, {
        connection,
        info,
        accounts: { ...state.accounts, accounts: noPlan },
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(html).toContain(
      'aria-label="Claude Code, 1 bot · New bots start here, Signed in. Open."',
    );
  });

  it("#4654: with no subscriptions: Claude Code and Codex under Subscriptions, each with its logo and Set up; one grey line where it can't be set up here", () => {
    const state = folded();
    const none = { ...state.accounts, accounts: [] };
    const drawn = (manages: boolean) =>
      draw(
        { ...state, accounts: none },
        createElement(Settings, {
          connection: { ...connection, canManage: manages },
          info,
          accounts: none,
          bots: BOTS,
          waitingMessages: "",
          initialSection: "accounts",
          updateReading: {} as never,
          onClose: () => {},
        }),
      );
    const html = drawn(true);
    expect(html).not.toContain("No subscriptions yet.");
    expect(html).not.toContain("What your bots run on");
    expect(html).not.toContain('data-testid="providers"');
    expect(html).toContain(">Subscriptions</h4>");
    const card = html.slice(html.indexOf('data-testid="no-subscriptions"'));
    expect([...card.matchAll(/data-logo="([^"]+)"/g)].map(([, logo]) => logo)).toEqual([
      "claude-code",
      "codex",
    ]);
    expect([...card.matchAll(/-title">([^<]+)</g)].map(([, title]) => title)).toEqual([
      "Claude Code",
      "Codex",
    ]);
    expect(
      [
        ...card.matchAll(/data-page="agents" data-agent="([^"]+)" aria-label="([^"]+)">Set up</g),
      ].map(([, agent, name]) => [agent, name]),
    ).toEqual([
      ["claude", "Set up Claude Code"],
      ["codex", "Set up Codex"],
    ]);
    expect(drawn(false)).toContain(
      '<p class="b-hint" data-testid="no-subscriptions">No subscriptions yet.</p>',
    );
    expect(drawn(false)).not.toContain(">Set up<");
  });

  /** The engine's agent rows the record has: the agents named, signed out or ready. */
  const agentRows = (rows: Array<[string, string]>) =>
    rows.map(([agent, state]) => ({
      agent,
      state,
      canInstall: true,
      canSignIn: true,
      installCommand: null,
      installing: false,
      installUnfinished: false,
      signingIn: false,
      lastSignIn: null,
    })) as unknown as NonNullable<ClawtrateState["engineAgents"]>;
  /** Settings › Providers drawn from `state`, on `on`. */
  const providersOf = (state: ClawtrateState, on: ConnectionState = connection) =>
    draw(
      state,
      createElement(Settings, {
        connection: on,
        info,
        accounts: state.accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
  /** Each row's Sign in: "filled", "grey", or null for none. */
  const signIns = (html: string) =>
    /data-testid="providers"[\s\S]*?<\/ul>/
      .exec(html)![0]
      .split("<li>")
      .slice(1)
      .map((row) => {
        const button = /<button[^>]*data-bs="sign-in"[^>]*>/.exec(row)?.[0];
        if (button === undefined) return null;
        return button.includes('data-variant="primary"') ? "filled" : "grey";
      });
  const codexOut = () => ({
    ...folded(),
    engineAgents: agentRows([
      ["claude", "ready"],
      ["codex", "not-signed-in"],
    ]),
  });

  it("#5714: with no subscriptions, each agent's row says which plan it takes, and that it isn't on the computer once the engine has looked", () => {
    const lines = (agents: Array<[string, string]>) => {
      const state = folded();
      const accounts = { ...state.accounts, accounts: [] };
      const html = providersOf({ ...state, accounts, engineAgents: agentRows(agents) });
      return [...html.matchAll(/class="sp-line"[^>]*>([^<]+)</g)].map(([, line]) => line);
    };
    const [claude, codex] = [
      "Needs a paid Claude plan.",
      "Works with any ChatGPT plan, even the free one.",
    ];
    expect(lines([])).toEqual([claude, codex]);
    expect(
      lines([
        ["claude", "looking"],
        ["codex", "not-found"],
      ]),
    ).toEqual([claude, `${codex} Not on this Mac.`]);
    // The welcome's rows take the same words from the same place.
    expect(toSetUp("codex", "this Mac")).toBe(`${codex} Not on this Mac.`);
  });

  /** The list as the engine's look of the agents, `agents`, leaves it, and each row's Set up. */
  const looked = (
    agents: Array<[agent: string, state: string]>,
    on: ConnectionState = connection,
    was: ClawtrateState = { ...initialState, connection: on, bots: BOTS },
  ) => {
    const opencode = agents.some(([agent]) => agent === "opencode");
    const shell = {
      ...SHELL,
      subscriptions: [
        ...SHELL.subscriptions.filter((each) => each.isDefault),
        ...(opencode ? [sub("opencode", "opencode", "Default", null)] : []),
      ],
      agents: agents.map(([agent, state]) => ({ agent, state })),
    } as unknown as Parameters<typeof foldAccounts>[1];
    const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
    const state = { ...foldAccounts(was, shell, read, NOW), engineAgents: agentRows(agents) };
    const html = providersOf(state, on);
    const rows =
      /data-testid="providers"[\s\S]*?<\/ul>/.exec(html)?.[0].split("<li>").slice(1) ?? [];
    return {
      state,
      rows: rows.map((row) => /aria-label="(Set up [^"]+)"/.exec(row)?.[1] ?? "listed"),
      lines: [...html.matchAll(/class="sp-line"[^>]*>([^<]+)</g)].map(([, line]) => line),
      setUps: html.split(">Set up<").length - 1,
    };
  };

  it("#5714: beside one that is set up, Claude Code or Codex that isn't on the computer is last, with the plan it takes and Set up, once", () => {
    const codex = "Works with any ChatGPT plan, even the free one. Not on this Mac.";
    const claude = "Needs a paid Claude plan. Not on this Mac.";
    const noCodex = looked([
      ["claude", "ready"],
      ["codex", "not-found"],
    ]);
    expect(noCodex.rows).toEqual(["listed", "Set up Codex"]);
    expect(noCodex.lines).toContain(codex);
    expect(noCodex.setUps).toBe(1);
    const noClaude = looked([
      ["claude", "not-found"],
      ["codex", "ready"],
    ]);
    expect(noClaude.rows).toEqual(["listed", "Set up Claude Code"]);
    expect(noClaude.lines).toContain(claude);
    // Both, beside another agent; that other one is never offered.
    const both = [
      ["claude", "not-found"],
      ["codex", "not-found"],
    ] satisfies Array<[string, string]>;
    expect(looked([...both, ["opencode", "ready"]]).rows).toEqual([
      "listed",
      "Set up Claude Code",
      "Set up Codex",
    ]);
    const noOther = looked([
      ["claude", "ready"],
      ["codex", "ready"],
      ["opencode", "not-found"],
    ]);
    expect(noOther.rows).toEqual(["listed", "listed"]);
  });

  it("#5714: no agent is listed as missing to who can't set it up, nor before a look has found it missing", () => {
    const missing: Array<[string, string]> = [
      ["claude", "ready"],
      ["codex", "not-found"],
    ];
    const member = looked(missing, { ...connection, canManage: false });
    expect(member.rows).toEqual(["listed"]);
    expect(member.setUps).toBe(0);
    for (const state of ["looking", "unchecked", "unknown", "not-signed-in"]) {
      const { rows, setUps } = looked([
        ["claude", "ready"],
        ["codex", state],
      ]);
      expect([state, rows, setUps]).toEqual([state, ["listed", "listed"], 0]);
    }
    // While it is looked for again, what the last look found stays.
    const again: typeof missing = [
      ["claude", "ready"],
      ["codex", "looking"],
    ];
    expect(looked(again, connection, looked(missing).state).rows).toEqual([
      "listed",
      "Set up Codex",
    ]);
  });

  it("#5805: an agent nobody has set up says so, as New bot does, until its free models are chosen or a bot is on it", () => {
    const said = (freeModels: "offered" | "chosen", bots = 0) => {
      const shell = {
        ...SHELL,
        subscriptions: [sub("opencode", "opencode", "Default", null)],
        agents: [{ agent: "opencode", state: "unknown", freeModels }],
      } as unknown as Parameters<typeof foldAccounts>[1];
      const start = { ...initialState, connection, bots: BOTS };
      const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
      const state = foldAccounts(start, shell, read, NOW);
      const account = byId(state, "opencode:opencode");
      const { line, warn } = providerRowState(account, [account], bots, "this Mac", NOW);
      return { line, warn, newBot: engineState(account, "this Mac") };
    };
    expect(said("offered")).toEqual({ line: "Not set up", warn: false, newBot: "Not set up" });
    expect(said("offered", 1).line).toBe("OpenCode · 1 bot");
    expect(said("chosen")).toEqual({ line: "OpenCode · No bots yet", warn: false, newBot: null });
  });

  it("offers Sign in on the signed-out row alone, first run's, to a connection that may", () => {
    // Codex's own is signed out; the rest are not.
    expect(signIns(providersOf(codexOut()))).toEqual([null, null, "filled", null]);
    const html = providersOf(codexOut(), { ...connection, canManage: false });
    expect(html).toContain("Signed out. Its bot waits.");
    expect(signIns(html)).toEqual([null, null, null, null]);
  });

  it("fills only the first Sign in on the card: the others are grey pills", () => {
    const shell = {
      ...SHELL,
      agents: [
        { agent: "claude", state: "not-signed-in" },
        { agent: "codex", state: "not-signed-in" },
      ],
    } as unknown as Parameters<typeof foldAccounts>[1];
    const start = { ...initialState, connection, bots: BOTS };
    const both = {
      ...foldAccounts(start, shell, { gatewayId: "gw", target: 1, connectedAt: 9 }, NOW),
      engineAgents: agentRows([
        ["claude", "not-signed-in"],
        ["codex", "not-signed-in"],
      ]),
    };
    // Claude Code's own and Codex's own are both signed out.
    expect(signIns(providersOf(both))).toEqual(["filled", null, "grey", null]);
  });

  it("offers Sign in only where first run's page can open at that agent", () => {
    const { engineAgents: _, ...none } = codexOut();
    expect(signIns(providersOf(none))).toEqual([null, null, null, null]);
    const otherOnly = { ...codexOut(), engineAgents: agentRows([["claude", "ready"]]) };
    expect(signIns(providersOf(otherOnly))).toEqual([null, null, null, null]);
  });

  it("#4119: a named one signed out has Sign in on its row, and its page opens on its sign-in, until it is signed in", () => {
    const owner = { ...connection, scopes: ["read", "operate", "manage", "owner"] };
    /**
     * Codex's "Side" as its own look found it, Codex's own signed in, and both agents' sign-ins
     * startable unless said.
     */
    const side = (change: Partial<GatewayAccount>, canSignIn = true) => {
      const state = folded();
      const accounts = state.accounts.accounts.map((each) =>
        each.id === "codex:side"
          ? { ...each, ...change }
          : each.id === "codex:codex"
            ? { ...each, status: "ok" as const }
            : each,
      );
      const rows = agentRows([
        ["claude", "ready"],
        ["codex", "ready"],
      ]).map((each) => (each.agent === "codex" ? { ...each, canSignIn } : each));
      return { ...state, accounts: { ...state.accounts, accounts }, engineAgents: rows };
    };
    const pageOf = (state: ClawtrateState, on: ConnectionState = owner) =>
      draw(
        state,
        createElement(Settings, {
          connection: on,
          info,
          accounts: state.accounts,
          bots: BOTS,
          waitingMessages: "",
          initialSection: "accounts",
          initialAccount: "codex:side",
          updateReading: {} as never,
          onClose: () => {},
        }),
      );
    const card = 'data-testid="subscription-sign-in"';
    const out = side({ ownSignIn: "not-signed-in" });
    // Its row's Sign in opens its page, where the card is, first and alone.
    expect(signIns(providersOf(out, owner))).toEqual([null, null, null, "filled"]);
    const html = pageOf(out);
    expect(html).toMatch(
      /data-testid="subscription"[^>]*>\s*<div[^>]*data-testid="subscription-sign-in"/,
    );
    expect(html).toContain("Sign in with the account for Side.");
    expect(html).toContain("Codex opens its sign-in page in your browser.");
    // On another computer, by code, as first run signs in there.
    expect(pageOf(out, { ...owner, scopes: ["read", "operate", "manage"] })).toContain(
      "Sign in with a code on OpenAI's page.",
    );
    // Not checked yet: on its page, not on its row.
    const unchecked = side({ ownSignIn: "unchecked" });
    expect(signIns(providersOf(unchecked, owner))).toEqual([null, null, null, null]);
    expect(pageOf(unchecked)).toContain(card);
    // Signed in, its folder moved, its agent's sign-in the engine can't start, or a connection
    // that may not: no card and no Sign in.
    for (const [state, on] of [
      [side({ ownSignIn: "ready" }), owner],
      [side({ ownSignIn: "not-signed-in", homeChanged: true }), owner],
      [side({ ownSignIn: "not-signed-in" }, false), owner],
      [out, { ...owner, canManage: false }],
    ] as const) {
      expect(pageOf(state, on)).not.toContain(card);
      expect(signIns(providersOf(state, on))).toEqual([null, null, null, null]);
    }
  });

  it("#4119: one added and never signed in says so in grey, until a bot waits on it; one signed in once says Signed out", () => {
    const state = folded();
    const side = byId(state, "codex:side");
    const said = (change: Partial<GatewayAccount>, bots = 0) => {
      const { line, warn } = providerRowState({ ...side, ...change }, [], bots, "this Mac", NOW);
      return [line, warn];
    };
    const never = { neverSignedIn: true } as const;
    expect(said({ ...never, ownSignIn: "not-signed-in" })).toEqual(["Not signed in yet.", false]);
    expect(said({ ...never, ownSignIn: "unchecked" })).toEqual(["Not signed in yet.", false]);
    expect(said({ ...never, ownSignIn: "not-signed-in" }, 1)).toEqual([
      "Not signed in yet · 1 bot",
      true,
    ]);
    expect(said({ ownSignIn: "not-signed-in" })).toEqual(["Signed out", true]);
    expect(said({ ...never, ownSignIn: "ready" })[0]).not.toContain("Not signed in");
    // A sign-in it can't reach, or a moved folder, isn't known to be missing.
    const unreachable = { ownSignIn: "not-signed-in", ownSignedOutBecause: "unreachable" } as const;
    expect(said({ ...never, ...unreachable })[0]).toBe("Clawtrate can’t reach this sign-in.");
    expect(said({ ...never, homeChanged: true })[0]).toBe(RUNS_ON_WORDS.homeChanged);
  });

  it("#4119: offers Add a subscription only where the engine can start Claude Code's or Codex's sign-in", () => {
    const add = 'data-page="add-subscription"';
    const html = providersOf(codexOut());
    expect(html).toContain(add);
    expect(html).toContain(">Add account<");
    // A Windows engine starts no sign-in: its rows say so.
    const windows = {
      ...folded(),
      engineAgents: agentRows([
        ["claude", "ready"],
        ["codex", "ready"],
      ]).map((each) => ({ ...each, canSignIn: false })),
    };
    expect(providersOf(windows)).not.toContain(add);
    // Neither program is on the computer; or only an agent that runs on its default alone.
    const missing = {
      ...folded(),
      engineAgents: agentRows([
        ["claude", "not-found"],
        ["codex", "not-found"],
        ["opencode", "ready"],
      ]),
    };
    expect(providersOf(missing)).not.toContain(add);
    // One that may not change subscriptions is offered nothing.
    expect(providersOf(codexOut(), { ...connection, canManage: false })).not.toContain(add);
  });

  it("#4119: an Add refused for a name in use says whose it is; any other refusal is the engine's own words", () => {
    const said = (refusal: string, listed = ["Home", "Work"]) =>
      addRefusedWords(refusal, "Claude Code", " work ", listed);
    expect(said(NAME_IN_USE)).toBe("You already have Claude Code\u00a0·\u00a0Work.");
    // Not on the list yet: only the engine knows it.
    expect(said(NAME_IN_USE, ["Home"])).toBe(NAME_IN_USE);
    const other = "The subscription's folder couldn't be made.";
    expect(said(other)).toBe(other);
  });

  it("draws nothing the engine doesn't give yet", () => {
    const html = settings();
    for (const missing of ["Add a subscription", "isn't available yet", "Default model"])
      expect(html, missing).not.toContain(missing);
  });
});

describe("where new bots start, and where a removed one's bots move", () => {
  /** The accounts with Claude Code's new bots started on `id` instead. */
  const startOn = (accounts: readonly GatewayAccount[], id: string): GatewayAccount[] =>
    accounts.map((each) => {
      if (each.provider !== "claude") return each;
      const { startsHere: _, ...rest } = each;
      return each.id === id ? { ...rest, startsHere: true } : rest;
    });

  it("marks the row the record marks, and follows the record when it moves", () => {
    const state = folded();
    expect(
      state.accounts.accounts.filter((each) => each.startsHere).map((each) => each.id),
    ).toEqual(["claude:claude", "codex:side"]);
    const accounts = {
      ...state.accounts,
      accounts: startOn(state.accounts.accounts, "claude:work"),
    };
    const html = draw(
      { ...state, accounts },
      createElement(Settings, {
        connection,
        info,
        accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(html).toContain('aria-label="Claude Code, Claude Max · 1 bot, Signed in. Open."');
    expect(html).toContain(
      'aria-label="Claude Code\u00a0·\u00a0Work, Claude Team · 1 bot · New bots start here. Open."',
    );
  });

  it("says it only where its agent has another subscription to start on", () => {
    const state = folded();
    const accounts = {
      ...state.accounts,
      accounts: state.accounts.accounts.filter(
        (each) => each.id === "claude:claude" || each.id === "codex:codex",
      ),
    };
    const html = draw(
      { ...state, accounts },
      createElement(Settings, {
        connection,
        info,
        accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(accounts.accounts.find((each) => each.id === "claude:claude")?.startsHere).toBe(true);
    // Its agent's only one: its program's name alone, its plan in the line.
    expect(html).toContain('aria-label="Claude Code, Claude Max · 1 bot, Signed in. Open."');
    expect(html).not.toContain(RUNS_ON_WORDS.startsHere);
  });

  it("#4425: moves them to the one new bots start on, named inside the sentence", () => {
    const state = folded();
    const work = byId(state, "claude:work");
    const to = movesTo(work, state.accounts.accounts)!;
    expect(to.id).toBe("claude:claude");
    expect(RUNS_ON_WORDS.movesTo(["Juniper"], providerName(to, state.accounts.accounts))).toBe(
      "Juniper moves to Claude Code.",
    );
    expect(
      RUNS_ON_WORDS.movesTo(["Juniper", "Otto"], providerName(to, state.accounts.accounts)),
    ).toBe("Juniper and Otto move to Claude Code.");
    expect(RUNS_ON_WORDS.waitsForSignIn("Claude Code", false)).toBe(
      "Claude Code is signed out, so they wait until you sign in.",
    );
  });

  it("joins the last two names with and, no comma before it; Bots on it stays a list", () => {
    expect(namesInLine(["Juniper"])).toBe("Juniper");
    expect(namesInLine(["Juniper", "Otto"])).toBe("Juniper and Otto");
    expect(namesInLine(["Juniper", "Otto", "Pip"])).toBe("Juniper, Otto and Pip");
    expect(namesInLine(["Juniper", "Otto", "Pip", "Marlow", "Scout"])).toBe(
      "Juniper, Otto, Pip and 2 more",
    );
    expect(botNames(["Juniper", "Otto"])).toBe("Juniper, Otto");
  });

  it("#4119: the removal question names the machine the folder is on, not this computer", () => {
    expect(RUNS_ON_WORDS.keepsFolders("Ben's Mac")).toBe(
      "Clawtrate keeps folders that may contain your files. Sign-in data may stay on Ben's Mac.",
    );
  });

  it("asks once before removing, in its own words", () => {
    expect(RUNS_ON_WORDS.removeAsk).toBe("Remove…");
    expect(RUNS_ON_WORDS.removeTitle("Claude Code\u00a0·\u00a0Work")).toBe(
      "Remove Claude Code\u00a0·\u00a0Work?",
    );
    expect(RUNS_ON_WORDS.keepsFolders("this computer")).toBe(
      "Clawtrate keeps folders that may contain your files. Sign-in data may stay on this computer.",
    );
    // What became of the folder, one line an outcome, on the machine named: none says signed out.
    const said = Object.fromEntries(
      Object.entries(RUNS_ON_WORDS.folderAfter).map(([outcome, line]) => [
        outcome,
        line("Ada's Mac"),
      ]),
    );
    expect(said).toEqual({
      deleted:
        "Subscription removed. Clawtrate deleted the empty folder on Ada's Mac. You may still be signed in.",
      gone: "Subscription removed. Its folder on Ada's Mac was already gone. You may still be signed in.",
      kept: "Subscription removed. Clawtrate kept the folder on Ada's Mac because it may contain your files. Sign-in data may still be there.",
      given:
        "Subscription removed. Clawtrate left the folder you chose on Ada's Mac untouched. Sign-in data may still be there.",
      unchecked:
        "Subscription removed. Clawtrate couldn't check the folder on Ada's Mac. You may still be signed in.",
      unknown:
        "Subscription removed. Clawtrate couldn't confirm whether the folder on Ada's Mac was removed. You may still be signed in.",
    });
    for (const line of Object.values(said)) expect(line).not.toMatch(/signed out|signs? you out/i);
  });

  it("moves them to the agent's own when it is the one new bots start on", () => {
    const state = folded();
    expect(movesTo(byId(state, "codex:side"), state.accounts.accounts)?.id).toBe("codex:codex");
    // Another chosen for Claude Code: Work's bots move there, not to the agent's own.
    const chosen = startOn(state.accounts.accounts, "claude:work");
    expect(movesTo(byId(state, "claude:work"), chosen)?.id).toBe("claude:claude");
    const other = { ...byId(state, "claude:work"), id: "claude:other", label: "Other" };
    expect(movesTo(other, [...chosen, other])?.id).toBe("claude:work");
  });
});

describe("a subscription whose folder moved or changed", () => {
  const owner = { ...connection, scopes: ["read", "operate", "manage", "owner"] };
  /** The state with Work's folder changed, as the shell says, or not. */
  const changed = (homeChanged: boolean): ClawtrateState => {
    const shell = {
      ...SHELL,
      subscriptions: SHELL.subscriptions.map((each) =>
        each.id === "work" ? { ...each, homeChanged } : each,
      ),
    };
    const start = { ...initialState, connection: owner, bots: BOTS };
    const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
    return foldAccounts(start, shell, read, NOW);
  };
  const settings = (state: ClawtrateState, on: ConnectionState = owner) =>
    draw(
      state,
      createElement(Settings, {
        connection: on,
        info,
        accounts: state.accounts,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
  const confirms = (html: string) => html.match(/data-bs="confirm-home"/g)?.length ?? 0;

  it("folds the record's homeChanged onto that account alone", () => {
    const state = changed(true);
    expect(
      state.accounts.accounts.filter((each) => each.homeChanged).map((each) => each.id),
    ).toEqual(["claude:work"]);
    expect(changed(false).accounts.accounts.some((each) => each.homeChanged)).toBe(false);
  });

  it("says so in its row, amber, with one Confirm, only where the record says so", () => {
    const html = settings(changed(true));
    expect(html).toContain(
      'aria-label="Claude Code\u00a0·\u00a0Work, Its folder has moved or changed. Open."',
    );
    expect(html).toContain('<span data-tone="warn">Its folder has moved or changed.</span>');
    expect(confirms(html)).toBe(1);
    const unchanged = settings(changed(false));
    expect(unchanged).not.toContain("Its folder has moved or changed.");
    expect(confirms(unchanged)).toBe(0);
  });

  it("offers Confirm only to the owner's own app", () => {
    const html = settings(changed(true), connection);
    expect(html).toContain("Its folder has moved or changed.");
    expect(confirms(html)).toBe(0);
  });

  const line = "Work's folder has moved or changed, so this didn't run.";
  /** Juniper's chat with one run that failed as `error` says. */
  const failedCard = (state: ClawtrateState, error: Run["error"]) => {
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
      state: "failed",
      outcomeKnown: true,
      endedAt: NOW + 300,
      error,
    } as Run;
    const transcript = {
      ...emptyActivity,
      sessionKey: "agent:juniper:task",
      status: "ready",
      items: [],
      runs: [run],
      outbox: [],
      error: null,
      hasMore: false,
    } as unknown as Transcript;
    return draw(
      state,
      createElement(RunEnding, {
        run,
        bot: BOTS[1]!,
        transcript,
        taskKey: "agent:juniper:task",
        connection: state.connection,
      } as never),
    );
  };

  it("leaves any other failure's card as it was, whatever subscription it names", () => {
    // Juniper runs on Work, whose folder the record says moved.
    for (const error of [
      { message: line, kind: "other" },
      { message: line, kind: "other", subscription: "work" },
    ]) {
      const html = failedCard(changed(true), error);
      expect(html).toContain(`<p class="turn-error-reason">${line}</p>`);
      expect(html).not.toContain('data-testid="home-changed-line"');
      expect(html).toBe(failedCard(changed(false), error));
    }
  });

  it("a moved folder's turn: the engine's line, leading to the subscription it was to run on", () => {
    const html = failedCard(changed(true), {
      message: line,
      kind: "home-changed",
      subscription: "work",
    });
    expect(html).toContain('data-testid="home-changed-line"');
    expect(html).toContain(`>${line}</button>`);
    expect(html).not.toContain("The reason is under Details.");
    // A subscription the record no longer has: no link to a page that isn't there.
    const gone = failedCard(changed(true), {
      message: line,
      kind: "home-changed",
      subscription: "x",
    });
    expect(gone).not.toContain('data-testid="home-changed-line"');
  });
});

describe("a bot whose subscription is used up", () => {
  const UNTIL = NOW + 2 * 60 * MIN;
  /**
   * The record with each of `out` used up until its time (null: none given), and each of `own`
   * with what its own look found.
   */
  const recordWith = (
    out: Record<string, number | null>,
    own: Record<string, Partial<(typeof SHELL.subscriptions)[number]>> = {},
  ): ClawtrateState => {
    const shell = {
      ...SHELL,
      subscriptions: SHELL.subscriptions.map((each) => ({
        ...each,
        ...(Object.hasOwn(out, each.id) ? { out: { until: out[each.id] ?? null } } : {}),
        ...own[each.id],
      })),
    };
    const start = { ...initialState, connection, bots: BOTS, workMachines: [] };
    return foldAccounts(start, shell, { gatewayId: "gw", target: 1, connectedAt: 9 }, NOW);
  };
  /** A failed run, on Work unless the record named another subscription or (null) none. */
  const failed = (kind: string, resetsAt?: number, ran: string | null = "work") => ({
    error: {
      kind,
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(ran === null ? {} : { subscription: ran }),
    },
  });
  /** Juniper's binding, on Work unless moved `to` another. */
  const juniper = (state: ClawtrateState, to?: string) => {
    const held = state.accounts.bindings.find((each) => each.botId === "juniper")!;
    return to === undefined ? held : { ...held, account: to };
  };
  const matched = (state: ClawtrateState, run = failed("usage-limit", UNTIL), now = NOW) =>
    usedUpOf(run, state.accounts.accounts, now)?.account.id ?? null;

  it("folds the record's out onto its account alone", () => {
    const state = recordWith({ work: UNTIL });
    expect(state.accounts.accounts.filter((each) => each.out).map((each) => each.id)).toEqual([
      "claude:work",
    ]);
    expect(byId(state, "claude:work").out).toEqual({ until: UNTIL });
  });

  it("finds the subscription the run ran on, as the record kept it, after a move too", () => {
    const state = recordWith({ work: UNTIL });
    expect(matched(state)).toBe("claude:work");
    // Moved onto Max since: the bot's binding plays no part, Work is still the one it ran on.
    expect(juniper(state, "claude:claude").account).toBe("claude:claude");
    expect(matched(state)).toBe("claude:work");
    // Another failure, or the one it ran on no longer used up: nothing.
    expect(matched(state, failed("other", UNTIL))).toBeNull();
    expect(matched(recordWith({}))).toBeNull();
    // Its own reset time, whatever the subscription's mark says now.
    expect(usedUpOf(failed("usage-limit", UNTIL + MIN), state.accounts.accounts, NOW)?.until).toBe(
      UNTIL + MIN,
    );
  });

  it("#7963: a limit on another computer never takes the local default account's reset", () => {
    const state = recordWith({ claude: UNTIL });
    const run = failed("usage-limit", UNTIL, "claude");
    expect(matched(state, run)).toBe("claude:claude");
    expect(usedUpOf({ ...run, failedOn: "air" }, state.accounts.accounts, NOW)).toBeNull();
  });

  it("never takes a run that names no subscription for one that is out", () => {
    // A turn an engine from before kept: which one it ran on is unknown, so the not-run card.
    expect(matched(recordWith({ work: UNTIL }), failed("usage-limit", UNTIL, null))).toBeNull();
    expect(matched(recordWith({ work: null }), failed("usage-limit", undefined, null))).toBeNull();
    // Nor one it names that is gone.
    expect(matched(recordWith({ work: UNTIL }), failed("usage-limit", UNTIL, "gone"))).toBeNull();
  });

  it("never confuses two of the agent's out until the same moment", () => {
    const both = recordWith({ work: UNTIL, claude: UNTIL });
    expect(matched(both)).toBe("claude:work");
    expect(matched(both, failed("usage-limit", UNTIL, "claude"))).toBe("claude:claude");
    const none = recordWith({ work: null, claude: null });
    expect(matched(none, failed("usage-limit"))).toBe("claude:work");
    expect(matched(none, failed("usage-limit", undefined, "claude"))).toBe("claude:claude");
  });

  /** Juniper's failed run, as the record has it, on the ordinary failure card at `now`. */
  const ordinaryCard = (
    state: ClawtrateState,
    error: { kind: string; resetsAt?: number; subscription?: string; message?: string },
    now = NOW,
  ) => {
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
      state: "failed",
      outcomeKnown: true,
      endedAt: NOW + 300,
      error: { message: "Usage limit reached.", ...error },
      // Its own message, which a manual Try again sends again.
      anchorItemId: "m1",
    } as Run;
    const transcript = {
      ...emptyActivity,
      sessionKey: "agent:juniper:task",
      status: "ready",
      items: [{ id: "m1", role: "user", blocks: [] }],
      runs: [run],
      outbox: [],
      error: null,
      hasMore: false,
    } as unknown as Transcript;
    vi.setSystemTime(now);
    try {
      return draw(
        state,
        createElement(RunEnding, {
          run,
          bot: BOTS[1]!,
          transcript,
          taskKey: "agent:juniper:task",
          connection: state.connection,
        } as never),
      );
    } finally {
      vi.setSystemTime(NOW);
    }
  };
  const times = (html: string, text: string) => html.split(text).length - 1;
  it.each([
    ["seven_day_opus", "Opus", "claude/opus", false],
    ["seven_day_opus", "Opus", "claude/claude-opus-4-6", false],
    ["seven_day_opus", "Opus", "claude/default", false],
    ["seven_day_opus", "Opus", "claude/sonnet", true],
    ["seven_day_sonnet", "Sonnet", "claude/claude-sonnet-4-5", false],
    ["seven_day_sonnet", "Sonnet", "claude/opus", true],
  ] as const)(
    "#7196: after %s the card names %s and checks the task's %s before offering another try",
    (choice, model, modelOverride, retry) => {
      const state = recordWith({});
      const key = "agent:juniper:task";
      const task = { key, modelOverride, inheritedModel: "claude/opus" } as Task;
      const failed = { kind: "usage-limit", subscription: "work", choice, resetsAt: UNTIL };
      // A reader without a model-specific card keeps the ordinary failure message.
      expect(usedUpOf({ error: failed }, state.accounts.accounts, NOW)).toBeNull();
      const html = ordinaryCard({ ...state, tasksByBot: { juniper: [task] } }, failed);
      expect(html).toContain(`The weekly limit for ${model} was reached.`);
      expect(html).not.toContain("Work is used up");
      expect(html.includes(">Try again<")).toBe(retry);
    },
  );

  it("#7196: switching to an available model on the same plan hides the offer to switch programs even without Try again", () => {
    const state = recordWith({});
    const work = byId(state, "claude:work");
    const codex = { ...byId(state, "codex:codex"), status: "ok" as const };
    const accounts = { ...state.accounts, accounts: [work, codex] };
    const chat = "agent:juniper:task";
    const render = (modelOverride: string) =>
      draw(
        { ...state, accounts, tasksByBot: { juniper: [{ key: chat, modelOverride } as Task] } },
        createElement(UsedUp, {
          runId: "run-1",
          chat,
          botName: "Juniper",
          used: { account: work, until: UNTIL, model: "Opus" },
          binding: juniper(state),
          accounts,
          connection,
          retry: null,
        }),
      );
    expect(render("claude/opus")).toContain('data-testid="use-instead"');
    expect(render("claude/sonnet")).not.toContain('data-testid="use-instead"');
  });

  const LIMIT = ">This turn hit a usage limit.<";
  const RESET = "The reported reset time is";

  it("#1649: a signed-out, missing or used-up card has Get help after its own button, also for someone who can't repair it", () => {
    const all = (bot: Bot, error: object, state: ClawtrateState, manage = true) => {
      const run = {
        ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
        ...{ state: "failed", outcomeKnown: true, endedAt: NOW + 300, error, anchorItemId: "m1" },
      } as Run;
      const on = { ...connection, canManage: manage };
      const html = draw(
        { ...state, connection: on },
        createElement(HelpProvider, {
          open: () => {},
          children: createElement(RunEnding, {
            ...{ run, bot, taskKey: `agent:${bot.id}:task`, connection: on },
            transcript: {
              ...{ ...emptyActivity, sessionKey: `agent:${bot.id}:task`, status: "ready" },
              ...{ items: [], runs: [run], outbox: [], error: null, hasMore: false },
            },
          } as never),
        }),
      );
      return [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((each) => each[1]);
    };
    const [, juniper, marlow] = BOTS as [Bot, Bot, Bot];
    // The agents' rows come with the accounts, from the same shell.
    const plain = { ...folded(), engineAgents: SHELL.agents as unknown as EngineAgent[] };
    const signedOutRun = { message: "", kind: "not-signed-in", subscription: "codex" };
    const missingRun = { message: "", kind: "not-found" };
    expect(all(marlow, signedOutRun, plain)).toEqual(["Sign in", "Get help"]);
    expect(all(marlow, signedOutRun, plain, false)).toEqual(["Get help"]);
    // A run that doesn't say which plan it was on, or whose bot has another now: none is guessed.
    const unnamed = { ...signedOutRun, subscription: undefined };
    expect(all(marlow, unnamed, plain)).toEqual(["Get help"]);
    expect(all(marlow, { ...signedOutRun, subscription: "side" }, plain)).toEqual(["Get help"]);
    expect(all(marlow, missingRun, plain)).toEqual(["Set up", "Get help"]);
    const limit = failed("usage-limit", UNTIL).error;
    const spent = recordWith({ work: UNTIL });
    const line = ["Move to Claude Code", "View in Providers", "Get help"];
    expect(all(juniper, limit, spent)).toEqual(line);
    expect(all(juniper, limit, spent, false)).toEqual(line.slice(1));
  });

  it("a turn from before the update, naming no subscription: its words, no account named, no Move", () => {
    // Work and Max are both used up until the reset the turn reported.
    const state = recordWith({ work: UNTIL, claude: UNTIL });
    const old = { kind: "usage-limit", resetsAt: UNTIL };
    const before = ordinaryCard(state, old);
    expect(before).toContain('data-testid="turn-error"');
    expect(before).not.toContain('data-testid="used-up"');
    expect(times(before, LIMIT)).toBe(1);
    expect(times(before, `>${RESET} ${untilWords(UNTIL, NOW)}.<`)).toBe(1);
    // No account named or linked, no Move to; Try again under its usual guards.
    expect(before).not.toMatch(/Work|Max|Move to/);
    expect(times(before, ">Try again<")).toBe(1);
    // Past the reset, the reason alone.
    const after = ordinaryCard(state, old, UNTIL + MIN);
    expect(times(after, LIMIT)).toBe(1);
    expect(after).not.toContain(RESET);
    expect(after).not.toMatch(/Work|Max|Move to/);
    // No reset time reported: the reason alone.
    const none = ordinaryCard(recordWith({ work: null }), { kind: "usage-limit" });
    expect(times(none, LIMIT)).toBe(1);
    expect(none).not.toContain(RESET);
  });

  it("a turn with no reset time, once its subscription's later mark has passed: the ordinary card says it hit a usage limit, with Try again", () => {
    // It ran out with no time given; a later turn marked Work until UNTIL, which has passed, and
    // the record held here hasn't been read since.
    const state = recordWith({ work: UNTIL });
    const forNow = { kind: "usage-limit", subscription: "work" };
    expect(usedUpOf({ error: forNow }, state.accounts.accounts, UNTIL - MIN)?.until).toBeNull();
    expect(usedUpOf({ error: forNow }, state.accounts.accounts, UNTIL)).toBeNull();
    const html = ordinaryCard(state, forNow, UNTIL + MIN);
    expect(html).not.toContain('data-testid="used-up"');
    expect(times(html, LIMIT)).toBe(1);
    expect(html).not.toContain("The reason is under Details.");
    expect(times(html, ">Try again<")).toBe(1);
    expect(html).not.toContain(RESET);
  });

  it("a turn that names its subscription, at or past its reset or no longer used up: it hit a usage limit, once, no time", () => {
    const named = { kind: "usage-limit", resetsAt: UNTIL, subscription: "work" };
    for (const html of [
      ordinaryCard(recordWith({ work: UNTIL }), named, UNTIL),
      ordinaryCard(recordWith({ work: UNTIL }), named, UNTIL + MIN),
      ordinaryCard(recordWith({}), named),
    ]) {
      expect(html).toContain('data-testid="turn-error"');
      expect(html).not.toContain('data-testid="used-up"');
      expect(times(html, LIMIT)).toBe(1);
      expect(html).not.toContain("The reason is under Details.");
      expect(html).not.toContain(RESET);
      expect(html).not.toMatch(/used up|Move to/);
      expect(times(html, ">Try again<")).toBe(1);
    }
  });

  it("past the used-up card, with or without the provider's words, its subscription gone or moved: the same reason", () => {
    const named = { kind: "usage-limit", resetsAt: UNTIL, subscription: "work" };
    const cases = [
      // Its provider's words kept, or none given.
      ordinaryCard(recordWith({ work: UNTIL }), named, UNTIL + MIN),
      ordinaryCard(recordWith({ work: UNTIL }), { ...named, message: "" }, UNTIL + MIN),
      // The subscription it ran on is gone, with its reset still ahead: no time either.
      ordinaryCard(recordWith({ work: UNTIL }), { ...named, subscription: "gone" }),
      // Out with no time, the bot since moved off it and its mark passed.
      ordinaryCard(recordWith({ work: NOW - MIN }), { kind: "usage-limit", subscription: "work" }),
    ];
    // The provider's own words stay under Details, which the card still offers.
    expect(cases[0]).toContain(">Details<");
    for (const html of cases) {
      expect(times(html, LIMIT)).toBe(1);
      expect(html).not.toContain(RESET);
      expect(html).not.toContain("The model's provider refused the request.");
      expect(html).not.toContain('data-testid="used-up"');
    }
  });

  it("stands only until its reset: at or past it, the same day or an earlier one, the not-run card", () => {
    const state = recordWith({ work: UNTIL });
    expect(matched(state, failed("usage-limit", UNTIL), UNTIL)).toBeNull();
    expect(matched(state, failed("usage-limit", UNTIL), UNTIL + 60 * MIN)).toBeNull();
    const yesterday = NOW - 24 * 60 * MIN;
    expect(
      matched(recordWith({ work: yesterday }), failed("usage-limit", yesterday), NOW),
    ).toBeNull();
    // No reset time: it stays the used-up card.
    expect(matched(recordWith({ work: null }), failed("usage-limit"), NOW + 24 * 60 * MIN)).toBe(
      "claude:work",
    );
  });

  it("moves to another of the agent's that isn't used up, a passed mark not counting", () => {
    const work = (state: ClawtrateState) => byId(state, "claude:work");
    const state = recordWith({ work: UNTIL });
    expect(carryOnWith(work(state), state.accounts.accounts, NOW)?.id).toBe("claude:claude");
    // Max used up too, with a time still ahead or none: no other.
    const both = recordWith({ work: UNTIL, claude: UNTIL + MIN });
    expect(carryOnWith(work(both), both.accounts.accounts, NOW)).toBeUndefined();
    const forNow = recordWith({ work: UNTIL, claude: null });
    expect(carryOnWith(work(forNow), forNow.accounts.accounts, NOW)).toBeUndefined();
    // Max's mark from before, its reset passed though the shell hasn't been read since: it counts.
    const stale = recordWith({ work: UNTIL, claude: NOW - MIN });
    expect(carryOnWith(work(stale), stale.accounts.accounts, NOW)?.id).toBe("claude:claude");
    // Never another agent's: Codex's own is signed out and Side is Codex's only other.
    expect(carryOnWith(byId(state, "codex:side"), state.accounts.accounts, NOW)).toBeUndefined();
  });

  it("#7386: never to a plan last read as full, until that limit's reset", () => {
    const reads = (...windows: { id: string; usedPercent: number; resetsAt?: string }[]) => {
      const start = { ...initialState, connection, bots: BOTS };
      const subscriptions = SHELL.subscriptions.map((each) =>
        each.id === "claude"
          ? { ...each, limits: { windows, seenAt: 1 } }
          : each.id === "work"
            ? { ...each, out: { until: UNTIL } }
            : each,
      );
      const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
      const state = foldAccounts(start, { ...SHELL, subscriptions } as typeof SHELL, read, NOW);
      const { accounts } = state.accounts;
      return (now = NOW) => carryOnWith(byId(state, "claude:work"), accounts, now)?.id;
    };
    const day = 24 * 60 * MIN;
    const weekly = { id: "seven_day", usedPercent: 100, resetsAt: at(3 * day) };
    const to = reads({ id: "five_hour", usedPercent: 100, resetsAt: at(60 * MIN) }, weekly);
    expect(to()).toBeUndefined();
    // Two full: the later of them counts.
    expect(to(NOW + 60 * MIN)).toBeUndefined();
    expect(to(NOW + 3 * day)).toBe("claude:claude");
    // Nearly full, one model's full limit, and one with no reset given say nothing against it.
    for (const window of [
      { ...weekly, usedPercent: 99 },
      { ...weekly, id: "seven_day_opus" },
      { id: "seven_day", usedPercent: 100 },
    ])
      expect(reads(window)()).toBe("claude:claude");
  });

  const retry = { word: "Try again", send: () => {}, busy: false, error: null };
  const card = (
    state: ClawtrateState,
    {
      to,
      on = connection,
      retryOf = retry,
      run = failed("usage-limit", UNTIL),
    }: {
      to?: string;
      on?: ConnectionState;
      retryOf?: typeof retry | null;
      run?: ReturnType<typeof failed>;
    } = {},
  ) => {
    const binding = juniper(state, to);
    const used = usedUpOf(run, state.accounts.accounts, NOW)!;
    return draw(
      state,
      createElement(UsedUp, {
        runId: "run-1",
        botName: "Juniper",
        used,
        binding,
        accounts: state.accounts,
        connection: on,
        retry: retryOf,
      }),
    );
  };
  const buttons = (html: string) =>
    [...html.matchAll(/<button[^>]*data-variant="primary"[^>]*>([^<]*)<\/button>/g)].map(
      (each) => each[1],
    );
  const title = (html: string) => /<p class="fr-name">([^<]*)<\/p>/.exec(html)![1];

  it("#4425: before the move: which and until when, and one filled Move to, each naming it for its place", () => {
    const html = card(recordWith({ work: UNTIL }));
    // The card's own words for the time, in the runner's zone, whatever day that makes it.
    expect(title(html)).toBe(
      `Claude Code\u00a0·\u00a0Work is used up until ${untilWords(UNTIL, NOW)}.`,
    );
    expect(buttons(html)).toEqual(["Move to Claude Code"]);
  });

  it("#4425: after the move: where the bot runs now, named inside the sentence, and the not-run card's Try again", () => {
    const state = recordWith({ work: UNTIL });
    const html = card(state, { to: "claude:claude" });
    expect(title(html)).toBe("Juniper now runs on Claude Code.");
    expect(buttons(html)).toEqual(["Try again"]);
    // The not-run card has no Try again for it: none here either.
    expect(buttons(card(state, { to: "claude:claude", retryOf: null }))).toEqual([]);
  });

  it("with no reset time: used up for now, the same button rule", () => {
    const html = card(recordWith({ work: null }), { run: failed("usage-limit") });
    expect(title(html)).toBe("Claude Code\u00a0·\u00a0Work is used up for now.");
    expect(buttons(html)).toEqual(["Move to Claude Code"]);
  });

  it("off the connection, no Move to and no Try again", () => {
    const state = recordWith({ work: UNTIL });
    const lost = { ...connection, status: "disconnected" as const };
    expect(buttons(card(state, { on: lost }))).toEqual([]);
    expect(buttons(card(state, { on: lost, to: "claude:claude" }))).toEqual([]);
  });

  it("no other of the agent's, or a connection that can't move a bot: the line alone", () => {
    expect(buttons(card(recordWith({ work: UNTIL, claude: UNTIL + MIN })))).toEqual([]);
    expect(
      buttons(card(recordWith({ work: UNTIL }), { on: { ...connection, canManage: false } })),
    ).toEqual([]);
  });

  it("F-480: Move names its target, never one an added subscription's own look found signed out or without its program", () => {
    // The bot ran on Claude Code's own, used up and still on it; Work is the agent's only other.
    const max = (own?: Parameters<typeof recordWith>[1]) =>
      card(recordWith({ claude: UNTIL }, own), {
        to: "claude:claude",
        run: failed("usage-limit", UNTIL, "claude"),
      });
    const toWork = ["Move to Claude Code\u00a0·\u00a0Work"];
    expect(buttons(max())).toEqual(toWork);
    for (const state of ["ready", "unchecked", "unknown"] as const)
      expect(buttons(max({ work: { state } }))).toEqual(toWork);
    // Its program couldn't be reached: not confirmed signed out.
    expect(
      buttons(max({ work: { state: "not-signed-in", signedOutBecause: "unreachable" } })),
    ).toEqual(toWork);
    for (const state of ["not-signed-in", "not-found"] as const) {
      const html = max({ work: { state } });
      expect(title(html)).toBe(`Claude Code is used up until ${untilWords(UNTIL, NOW)}.`);
      expect(buttons(html)).toEqual([]);
      expect(view(html)).toEqual([["claude:claude", "View in Providers"]]);
    }
  });

  /** The card's View in Providers: the subscription it opens, and its name. */
  const view = (html: string) =>
    [
      ...html.matchAll(
        /<button[^>]*data-testid="view-in-providers" data-account="([^"]*)"[^>]*>([^<]*)<\/button>/g,
      ),
    ].map((each) => [each[1], each[2]]);

  it("while it says used up: View in Providers, for the subscription the turn's record names", () => {
    const state = recordWith({ work: UNTIL });
    expect(view(card(state))).toEqual([["claude:work", "View in Providers"]]);
    expect(view(card(recordWith({ work: null }), { run: failed("usage-limit") }))).toEqual([
      ["claude:work", "View in Providers"],
    ]);
    // A way there, not a write: on a connection that can't write, or away, it stays.
    expect(view(card(state, { on: { ...connection, canManage: false } }))).toHaveLength(1);
    expect(view(card(state, { on: { ...connection, status: "disconnected" } }))).toHaveLength(1);
  });

  it("once moved, or with no subscription recorded, no View in Providers", () => {
    const state = recordWith({ work: UNTIL });
    expect(view(card(state, { to: "claude:claude" }))).toEqual([]);
    const { subscription: _, ...unnamed } = failed("usage-limit", UNTIL).error!;
    expect(usedUpOf({ error: unnamed }, state.accounts.accounts, NOW)).toBeNull();
  });
});

describe("the agent's own and a named one of the same name (#2631)", () => {
  const HOUR = 60 * 60_000;
  const until = NOW + HOUR;
  /**
   * Claude Code's own (plan Max) and Work, renamed `name`; `out` is used up until an hour from now.
   * Otto runs on the agent's own, Juniper on Work.
   */
  const named = (name: string, out: "claude:claude" | "claude:work"): ClawtrateState => {
    const state = folded();
    return {
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) => ({
          ...each,
          ...(each.id === "claude:work" ? { label: name } : {}),
          ...(each.id === out ? { out: { until } } : {}),
        })),
      },
    };
  };
  const account = (state: ClawtrateState, id: string) =>
    state.accounts.accounts.find((each) => each.id === id)!;
  const bound = (state: ClawtrateState, botId: string, to?: string) => {
    const held = state.accounts.bindings.find((each) => each.botId === botId)!;
    return to === undefined ? held : { ...held, account: to };
  };
  const usedUpCard = (state: ClawtrateState, botId: string, out: string, to?: string) =>
    draw(
      state,
      createElement(UsedUp, {
        runId: "run-1",
        botName: botId === "otto" ? "Otto" : "Juniper",
        used: { account: account(state, out), until },
        binding: bound(state, botId, to),
        accounts: state.accounts,
        connection,
        retry: { word: "Try again", send: () => {}, busy: false, error: null },
      }),
    );
  const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  const sheetNames = (state: ClawtrateState, botId: string) =>
    [
      ...draw(
        state,
        createElement(RunsOnSheet, {
          botId,
          botName: botId,
          binding: bound(state, botId),
          accounts: state.accounts,
          connection,
          admin: true,
          announce: () => {},
          onClose: () => {},
        }),
      ).matchAll(/<span class="b-choice-name">([^<]+)<\/span>/g),
    ]
      .map((m) => m[1])
      .slice(0, 2);
  const providerNames = (state: ClawtrateState) =>
    [
      ...draw(
        state,
        createElement(Settings, {
          connection,
          info,
          accounts: state.accounts,
          bots: BOTS,
          waitingMessages: "",
          initialSection: "accounts",
          updateReading: {} as never,
          onClose: () => {},
        }),
      ).matchAll(/<span class="b-choice-name">([^<]+)<\/span>/g),
    ]
      .map((m) => m[1])
      .slice(0, 2);
  const at = untilWords(until, NOW);

  for (const name of ["Max", "max", " max "]) {
    it(`the agent's own used up, Work named ${JSON.stringify(name)}: each by its one name everywhere`, () => {
      const state = named(name, "claude:claude");
      const card = text(usedUpCard(state, "otto", "claude:claude"));
      expect(card).toContain(`|Claude Code is used up until ${at}.|`);
      expect(card).toContain(`|Move to Claude Code\u00a0·\u00a0${name}|`);
      const after = text(usedUpCard(state, "otto", "claude:claude", "claude:work"));
      expect(after).toContain(`|Otto now runs on Claude Code\u00a0·\u00a0${name}.|`);
      expect(tab(state, BOTS[0]!)).toMatch(/aria-label="Runs on, Claude Code[,.]/);
      expect(sheetNames(state, "otto")).toEqual(["Claude Code", `Claude Code\u00a0·\u00a0${name}`]);
      expect(providerNames(state)).toEqual(["Claude Code", `Claude Code\u00a0·\u00a0${name}`]);
    });
  }

  it("Work named Max used up, the agent's own free: Move to Claude Code, and the confirmation says so", () => {
    const state = named("Max", "claude:work");
    const card = text(usedUpCard(state, "juniper", "claude:work"));
    expect(card).toContain(`|Claude Code\u00a0·\u00a0Max is used up until ${at}.|`);
    expect(card).toContain("|Move to Claude Code|");
    const after = text(usedUpCard(state, "juniper", "claude:work", "claude:claude"));
    expect(after).toContain("|Juniper now runs on Claude Code.|");
    expect(tab(state, BOTS[1]!)).toMatch(/aria-label="Runs on, Claude Code\u00a0·\u00a0Max[,.]/);
    expect(sheetNames(state, "juniper")).toEqual(["Claude Code", "Claude Code\u00a0·\u00a0Max"]);
    expect(providerNames(state)).toEqual(["Claude Code", "Claude Code\u00a0·\u00a0Max"]);
  });
});
