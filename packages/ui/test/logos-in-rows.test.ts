// On the engine, every row that names an agent or a subscription draws that agent's logo, hidden
// beside the name, told from the record: the account picker (New bot, Change account), a bot's
// Account row on its Settings tab, and Usage's limits. An agent without a logo, and every row on a
// gateway, draw what they drew.
import {
  initialAccountsState,
  initialState,
  initialUsage,
  type AccountsState,
  type Bot,
  type BotBinding,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { AccountChoices } from "../src/bots/AccountChoices.tsx";
import { Settings } from "../src/Settings.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";
import { UsageNotes } from "../src/usage/ConversationUsage.tsx";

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

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;

const connectionOf = (engine: boolean): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

function draw(state: ClawtrateState, child: ReactElement): string {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: child }));
}

/** Each agent tile in the markup: its classes and its logo, and whether it is hidden. */
const tiles = (html: string) =>
  [...html.matchAll(/<span class="agent-tile ([^"]+)"([^>]*)>/g)].map(([, size, rest]) => ({
    size,
    logo: /data-logo="([^"]+)"/.exec(rest!)?.[1] ?? null,
    hidden: rest!.includes('aria-hidden="true"'),
  }));

const account = (provider: string): GatewayAccount => ({
  id: `${provider}:${provider}`,
  provider,
  label: null,
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: `Your ${provider} plan`,
  detail: `Through ${provider} on this Mac.`,
});

// "acme" stands for an agent with no logo.
const LIST = [account("claude"), account("codex"), account("acme")];

beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null, createElement: () => ({}) });
  // The model menu measures the window it opens in.
  vi.stubGlobal("innerHeight", 900);
});

describe("the account picker (New bot, Change account)", () => {
  const picker = (engine: boolean) => {
    const accounts: AccountsState = { ...initialAccountsState, status: "ready", accounts: LIST };
    const state = { ...initialState, connection: connectionOf(engine), accounts };
    return draw(
      state,
      createElement(AccountChoices, {
        label: "Accounts",
        list: LIST,
        accounts,
        bots: [],
        chosen: null,
        onChoose: () => {},
        disabled: false,
        gatewayLine: "",
        now: 0,
        engine: engine ? { computer: "this Mac" } : null,
      }),
    );
  };

  it("on the engine, each account beside its agent's logo; one without a logo, and a gateway's, as before", () => {
    const html = picker(true);
    expect(tiles(html)).toEqual([
      { size: "b-agent-logo", logo: "claude-code", hidden: true },
      { size: "b-agent-logo", logo: "codex", hidden: true },
    ]);
    // The tile is inside the claude and codex rows, before their words; the row's name is its own.
    for (const [provider, logo, name] of [
      ["claude", "claude-code", "Claude Code"],
      ["codex", "codex", "Codex"],
    ])
      expect(html).toMatch(
        new RegExp(
          `aria-label="${name}"[^>]*data-value="${provider}:${provider}"[^>]*><span class="agent-tile b-agent-logo" data-logo="${logo}"`,
        ),
      );
    expect(html).toMatch(/data-value="acme:acme"[^>]*><span class="b-choice-text">/);
    expect(tiles(picker(false))).toEqual([]);
  });
});

describe("a bot's Runs on row on its Settings tab", () => {
  const BOT: Bot = {
    id: "ada",
    name: "Ada",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  /** Ada's accounts as the engine's client folds them, on `agent`'s default subscription. */
  const folded = (agent: "claude" | "codex") =>
    foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      {
        sequence: 1,
        tasks: [],
        bots: [
          {
            id: BOT.id,
            name: BOT.name,
            picture: null,
            agent,
            model: null,
            effort: null,
            subscription: agent,
            createdAt: 1,
            status: "ready",
            failure: null,
            nameBy: null,
          },
        ],
        subscriptions: [
          { id: agent, agent, name: agent, isDefault: true, limits: null, out: null },
        ],
        agents: [{ agent, state: "ready" }],
      } as unknown as Parameters<typeof foldAccounts>[1],
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
  const tab = (engine: boolean, accounts: AccountsState) => {
    const connection = connectionOf(engine);
    return draw(
      { ...initialState, connection, accounts, bots: [BOT] },
      createElement(BotSettingsWithUsage, {
        bot: BOT,
        accounts,
        bots: [BOT],
        tasks: [],
        transcripts: {},
        connection,
        visible: true,
        announce: () => {},
        task: null,
      }),
    ).replaceAll("&#x27;", "'");
  };
  /** The Runs on row: its button, from its start to its end. */
  const row = (html: string) =>
    /<button[^>]*data-bs="subscription"[\s\S]*?<\/button>/.exec(html)![0];

  it("on the engine, the bot's agent's logo beside its name; its spoken name the same", () => {
    for (const [agent, logo, name] of [
      // The agent's own: its program's name alone.
      ["claude", "claude-code", "Claude Code"],
      ["codex", "codex", "Codex"],
    ] as const) {
      const html = row(tab(true, folded(agent)));
      expect(tiles(html), agent).toEqual([{ size: "b-value-logo", logo, hidden: true }]);
      expect(html).toContain(`aria-label="Runs on, ${name}. Open."`);
      expect(html).toContain(
        `<span class="b-open-value"><span class="agent-tile b-value-logo" data-logo="${logo}"`,
      );
    }
  });

  it("an agent without a logo draws the row with none", () => {
    const codex = folded("codex");
    const other = {
      ...codex,
      accounts: codex.accounts.map((each) => ({ ...each, provider: "acme" })),
      bindings: codex.bindings.map((each) => ({ ...each, provider: "acme" })),
    };
    expect(tiles(row(tab(true, other)))).toEqual([]);
  });
});

describe("the note above the composer for a limit near its end", () => {
  const note = (engine: boolean) => {
    const work = { ...account("codex"), id: "codex:work", label: "Work" };
    const window = { label: "Weekly", usedPercent: 92, resetAt: null };
    const limits = {
      status: "ok" as const,
      updatedAt: null,
      refreshing: false,
      providers: [
        {
          provider: "codex",
          displayName: engine ? "Work" : "OpenAI",
          windows: [window],
          error: null,
          ...(engine && { account: work.id }),
        },
      ],
    };
    const state: ClawtrateState = {
      ...initialState,
      connection: connectionOf(engine),
      accounts: {
        ...initialAccountsState,
        accounts: engine ? [...LIST, work] : [],
        bindings: engine
          ? ([{ botId: "ada", provider: "codex", account: work.id }] as BotBinding[])
          : [],
      },
      usage: { ...initialUsage, limits },
    };
    const bot = { id: "ada", name: "Ada", model: "codex/model-a" } as unknown as Bot;
    const html = draw(state, createElement(UsageNotes, { bot }));
    return /data-testid="limit-note"><p>([^<]*)</.exec(html)?.[1];
  };

  it("#4656: names the engine's subscription by its program and given name, and a gateway's as before", () => {
    // #6734: with no time known for its reading, none is said.
    expect(note(true)).toBe("Codex\u00a0·\u00a0Work reports 92% of its weekly limit used.");
    expect(note(false)).toMatch(
      /^OpenAI reports 92% .*\. It doesn&#x27;t say which of your OpenAI accounts\.$/,
    );
  });
});

describe("Usage's limits", () => {
  const usage = (engine: boolean) => {
    const connection = connectionOf(engine);
    const work = { ...account("codex"), id: "codex:work", label: "Work" };
    const accounts = {
      ...initialAccountsState,
      status: "ready" as const,
      labels: true,
      accounts: engine ? [...LIST, work] : [],
    };
    const window = { label: "5-hour", usedPercent: 40, resetAt: null };
    const limits = {
      status: "ok" as const,
      updatedAt: 9,
      refreshing: false,
      providers: [
        { provider: "claude", displayName: "Claude Code", windows: [window], error: null },
        { provider: "codex", displayName: "Codex", windows: [window], error: null },
        { provider: "acme", displayName: "Acme", windows: [window], error: null },
        // Reported nothing: its row says so, still beside its logo.
        { provider: "codex", displayName: "Work", windows: [], error: null },
      ].map((each, at) => (engine ? { ...each, account: accounts.accounts[at]!.id } : each)),
    };
    const state: ClawtrateState = {
      ...initialState,
      connection,
      accounts,
      usage: { ...initialUsage, limits },
    };
    return draw(
      state,
      createElement(Settings, {
        connection,
        info,
        accounts,
        bots: [],
        waitingMessages: "",
        initialSection: "usage",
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

  it("on the engine, each plan's row beside its agent's logo; one without, and a gateway's, as before", () => {
    const html = usage(true);
    const limits = /data-testid="limits"[\s\S]*$/.exec(html)![0];
    expect(
      [
        ...limits.matchAll(/<span class="sp-icon"[^>]*data-logo="([^"]+)" aria-hidden="true">/g),
      ].map(([, logo]) => logo),
    ).toEqual(["claude-code", "codex", "codex"]);
    expect(limits).toContain('<span class="u-plan-name"><span><b><bdi>acme<');
    expect(limits).toMatch(
      /data-logo="codex"[^>]*>(?:(?!u-plan-name).)*<bdi>Codex\u00a0·\u00a0Work<\/bdi>/,
    );
    expect(html).not.toContain("agent-tile");
    expect(tiles(usage(false))).toEqual([]);
  });
});
