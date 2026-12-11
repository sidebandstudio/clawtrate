// On the engine, a bot's Runs on row, the sheet that moves it, and Settings › Providers, drawn from
// the shell as the engine's client folds it: each subscription by its agent and its name or plan,
// the tightest limit and its reset, amber when signed out or nearly used up, the one new bots start
// on as the record marks it, where a removed one's bots move, and nothing drawn for what the engine
// does not say (the account's address, Add, Sign in, Usage).
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { foldUsage } from "../../engine-client/src/fold/usage.ts";
import { SUBSCRIPTION_NAME_MAX_CHARS } from "../../engine/src/subscriptions/record.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import {
  botNames,
  botsWord,
  limitLine,
  carryOnWith,
  movesTo,
  nameProblem,
  namesInLine,
  resetWords,
  RUNS_ON_WORDS,
  signedOutLine,
  subscriptionGroups,
  subscriptionName,
  usedUpOf,
} from "../src/bots/runs-on-words.ts";
import { UsedUp } from "../src/bots/UsedUp.tsx";
import { clockTime } from "../src/format.ts";
import { RunEnding } from "../src/LiveTurn.tsx";
import { Settings } from "../src/Settings.tsx";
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
  canWrite: true,
  canAdmin: true,
  engine: true,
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
        seenAt: 1,
      },
      true,
    ),
    sub("codex", "codex", "Default", null),
    sub("work", "claude", "Work", {
      windows: [{ id: "five_hour", usedPercent: 6 }],
      plan: "team",
      seenAt: 1,
    }),
    sub(
      "side",
      "codex",
      "Side",
      {
        windows: [{ id: "primary", usedPercent: 88, resetsAt: at(38 * MIN), windowMinutes: 300 }],
        plan: "plus",
        seenAt: 1,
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
      info,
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
  it("names it by its agent and its name, the agent's own by its plan, else the agent alone", () => {
    const state = folded();
    expect(subscriptionName(byId(state, "claude:claude"))).toBe("Claude Code\u00a0·\u00a0Max");
    expect(subscriptionName(byId(state, "claude:work"))).toBe("Claude Code\u00a0·\u00a0Work");
    expect(subscriptionName(byId(state, "codex:codex"))).toBe("Codex");
    // A plan this app doesn't know is not shown.
    const odd: GatewayAccount = { ...byId(state, "claude:claude"), plan: "self_serve_x" };
    expect(subscriptionName(odd)).toBe("Claude Code");
  });

  it("never breaks a name at its dot: no-break spaces on both sides", () => {
    const name = subscriptionName(byId(folded(), "claude:work"));
    expect(name).toBe("Claude Code\u00a0·\u00a0Work");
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
      'aria-label="Runs on, Claude Code\u00a0·\u00a0Max, 62% left, resets in 2 h 14 min. Open."',
    );
    // In this order, so a narrow panel stacks them: "Runs on", what it runs on, then the limit.
    const shown = row.replace(/<span class="agent-tile[^"]*"[^>]*>.*?<\/span>/, "");
    expect(shown).toContain(
      '<span class="b-open-body b-runs-on"><span class="b-row-main"><span>Runs on</span></span>' +
        '<span class="b-open-value"><span>Claude Code\u00a0·\u00a0Max</span></span>' +
        '<small class="b-runs-on-line">62% left, resets in 2 h 14 min</small></span>',
    );
    expect(html).not.toContain('data-bs="account"');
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
  it("lists every subscription by agent, with what's left, the bot's own checked", () => {
    const state = folded();
    const html = draw(
      state,
      createElement(RunsOnSheet, {
        botId: "otto",
        botName: "Otto",
        binding: state.accounts.bindings.find((each) => each.botId === "otto")!,
        accounts: state.accounts,
        connection,
        admin: true,
        announce: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain("Otto runs on");
    const groups = [...html.matchAll(/<h4 class="b-group"[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1]);
    expect(groups).toEqual(["Claude Code", "Codex"]);
    const rows = [
      ...html.matchAll(/<button[^>]*role="radio"[^>]*aria-checked="(\w+)"[\s\S]*?<\/button>/g),
    ];
    expect(rows.map((m) => m[1])).toEqual(["true", "false", "false", "false"]);
    const text = rows.map((m) => m[0].replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
    // Its name, then its plan unless that is its name, then what is left.
    expect(text).toEqual([
      "|Max|62% left, resets in 2 h 14 min|",
      "|Work|Team · 94% left|",
      "|Codex|Signed out. Its bot waits.|",
      "|Side|Plus · |12% left, resets in 38 min|",
    ]);
    expect(rows[3]![0]).toContain('<span data-tone="warn">12% left, resets in 38 min</span>');
    expect(html).toContain(
      "Otto moves from its next task. A task that's running finishes where it started.",
    );
    // Adding one is a later piece: no row for it yet.
    expect(html).not.toContain("Add a subscription");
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
        checkIns: undefined,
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

  it("is titled Providers, a row each subscription with its plan and bots, amber signed out", () => {
    const html = settings();
    expect(html).toMatch(/<h3 id="b-section-title"[^>]*>Providers<\/h3>/);
    expect(html).toMatch(/class="b-nav-item"[^>]*>Providers</);
    expect(html).not.toMatch(/class="b-nav-item"[^>]*>Accounts</);
    const list = /data-testid="providers"[\s\S]*?<\/ul>/.exec(html)![0];
    const rows = [...list.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual([
      "Claude Code\u00a0·\u00a0Max, 1 bot · New bots start here. Open.",
      "Claude Code\u00a0·\u00a0Work, Team · 1 bot. Open.",
      "Codex, Signed out. Its bot waits. Open.",
      "Codex\u00a0·\u00a0Side, Plus · No bots yet · New bots start here. Open.",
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
        checkIns: undefined,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(html).toContain('aria-label="Claude Code, 1 bot · New bots start here. Open."');
  });

  it("with no subscriptions: one grey line, and first run's page a press away", () => {
    const state = folded();
    const none = { ...state.accounts, accounts: [] };
    const html = draw(
      { ...state, accounts: none },
      createElement(Settings, {
        connection,
        info,
        accounts: none,
        checkIns: undefined,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(html).toContain(
      '<p class="b-hint" data-testid="no-subscriptions">No subscriptions yet.</p>',
    );
    expect(html).toMatch(/data-page="agents"[\s\S]*?What your bots run on/);
    expect(html).not.toContain('data-testid="providers"');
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
        checkIns: undefined,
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

  it("offers Sign in on the signed-out row alone, first run's, to a connection that may", () => {
    // Codex's own is signed out; the rest are not.
    expect(signIns(providersOf(codexOut()))).toEqual([null, null, "filled", null]);
    const html = providersOf(codexOut(), { ...connection, canAdmin: false });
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

  it("draws nothing the engine doesn't give yet", () => {
    const html = settings();
    for (const missing of [
      "See usage",
      "Add a subscription",
      "isn't available yet",
      "Default model",
    ])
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
        checkIns: undefined,
        bots: BOTS,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    );
    expect(html).toContain('aria-label="Claude Code\u00a0·\u00a0Max, 1 bot. Open."');
    expect(html).toContain(
      'aria-label="Claude Code\u00a0·\u00a0Work, Team · 1 bot · New bots start here. Open."',
    );
  });

  it("moves them to the one new bots start on, named in its words", () => {
    const state = folded();
    const work = byId(state, "claude:work");
    const to = movesTo(work, state.accounts.accounts)!;
    expect(to.id).toBe("claude:claude");
    expect(RUNS_ON_WORDS.movesTo(["Juniper"], subscriptionName(to))).toBe(
      "Juniper moves to Claude Code\u00a0·\u00a0Max.",
    );
    expect(RUNS_ON_WORDS.movesTo(["Juniper", "Otto"], subscriptionName(to))).toBe(
      "Juniper and Otto move to Claude Code\u00a0·\u00a0Max.",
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

  it("asks once before removing, in its own words", () => {
    expect(RUNS_ON_WORDS.removeAsk).toBe("Remove…");
    expect(RUNS_ON_WORDS.removeTitle("Claude Code\u00a0·\u00a0Work")).toBe(
      "Remove Claude Code\u00a0·\u00a0Work?",
    );
    expect(RUNS_ON_WORDS.signInAgain).toBe("Adding it back means signing in again.");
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
        checkIns: undefined,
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

  it("leaves a chat's failure card as it was: the engine doesn't say which subscription failed", () => {
    const line =
      "Work's folder has moved or changed, so this didn't run. Confirm it under Providers.";
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
      state: "failed",
      outcomeKnown: true,
      endedAt: NOW + 300,
      error: { message: line, kind: "other" },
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
    const card = (state: ClawtrateState) =>
      draw(
        state,
        createElement(RunEnding, {
          run,
          bot: BOTS[1]!,
          transcript,
          taskKey: "agent:juniper:task",
          connection: state.connection,
        } as never),
      );
    // Juniper runs on Work, whose folder the record says moved.
    const html = card(changed(true));
    expect(html).toContain("The reason is under Details.");
    expect(html).not.toContain("Confirm it under Providers.");
    expect(html).toBe(card(changed(false)));
  });
});

describe("a bot whose subscription is used up", () => {
  const UNTIL = NOW + 2 * 60 * MIN;
  /** The record with `out` subscriptions used up until UNTIL, and `bot` on `on`. */
  const recordWith = (out: string[]): ClawtrateState => {
    const shell = {
      ...SHELL,
      subscriptions: SHELL.subscriptions.map((each) =>
        out.includes(each.id) ? { ...each, out: { until: UNTIL } } : each,
      ),
    };
    const start = { ...initialState, connection, bots: BOTS };
    return foldAccounts(start, shell, { gatewayId: "gw", target: 1, connectedAt: 9 }, NOW);
  };
  const failed = (kind: string, resetsAt?: number) => ({
    error: { kind, ...(resetsAt === undefined ? {} : { resetsAt }) },
  });
  const juniper = (state: ClawtrateState) =>
    state.accounts.bindings.find((each) => each.botId === "juniper")!;

  it("folds the record's out onto its account alone", () => {
    const state = recordWith(["work"]);
    expect(state.accounts.accounts.filter((each) => each.out).map((each) => each.id)).toEqual([
      "claude:work",
    ]);
    expect(byId(state, "claude:work").out).toEqual({ until: UNTIL });
  });

  it("names it from the record: the bot's subscription out until the run's own reset", () => {
    const state = recordWith(["work"]);
    const { accounts } = state.accounts;
    const used = usedUpOf(failed("usage-limit", UNTIL), juniper(state), accounts);
    expect(used?.account.id).toBe("claude:work");
    expect(used?.until).toBe(UNTIL);
    expect(RUNS_ON_WORDS.usedUp(subscriptionName(used!.account), "7:20 PM")).toBe(
      "Claude Code\u00a0·\u00a0Work is used up until 7:20 PM",
    );
    // Another failure, another reset, no reset given, or the subscription not out: nothing.
    expect(usedUpOf(failed("other", UNTIL), juniper(state), accounts)).toBeNull();
    expect(usedUpOf(failed("usage-limit", UNTIL + MIN), juniper(state), accounts)).toBeNull();
    expect(usedUpOf(failed("usage-limit"), juniper(state), accounts)).toBeNull();
    expect(
      usedUpOf(failed("usage-limit", UNTIL), juniper(state), recordWith([]).accounts.accounts),
    ).toBeNull();
    // Moved off it since: its binding is another subscription's.
    expect(
      usedUpOf(failed("usage-limit", UNTIL), { account: "claude:claude" }, accounts),
    ).toBeNull();
  });

  it("carries on with another of the agent's that isn't used up, and none when there is none", () => {
    const state = recordWith(["work"]);
    const { accounts } = state.accounts;
    expect(carryOnWith(byId(state, "claude:work"), accounts)?.id).toBe("claude:claude");
    // Both of Claude Code's used up: none.
    const both = recordWith(["work", "claude"]).accounts.accounts;
    expect(carryOnWith(byId(state, "claude:work"), both)).toBeUndefined();
    // Never another agent's: Codex's own is signed out and Side is Codex's only other.
    expect(carryOnWith(byId(state, "codex:side"), accounts)).toBeUndefined();
  });

  const card = (state: ClawtrateState, on: ConnectionState = connection) => {
    const binding = juniper(state);
    const used = usedUpOf(failed("usage-limit", UNTIL), binding, state.accounts.accounts)!;
    return draw(
      state,
      createElement(UsedUp, {
        runId: "run-1",
        used,
        binding,
        accounts: state.accounts,
        connection: on,
      }),
    );
  };

  it("says which and until when, with one Carry on when the agent has another", () => {
    const html = card(recordWith(["work"]));
    expect(html).toContain(`Claude Code\u00a0·\u00a0Work is used up until ${clockTime(UNTIL)}</p>`);
    expect(html.match(/data-testid="carry-on"/g)).toHaveLength(1);
    expect(html).toContain(">Carry on with Max</button>");
  });

  it("has no button when the agent has no other, or the connection can't move a bot", () => {
    expect(card(recordWith(["work", "claude"]))).not.toContain('data-testid="carry-on"');
    expect(card(recordWith(["work"]), { ...connection, canAdmin: false })).not.toContain(
      'data-testid="carry-on"',
    );
  });
});
