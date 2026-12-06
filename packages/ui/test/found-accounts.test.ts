// Accounts the gateway's finder found, where an account is connected: first in Connect an account,
// after the accounts the gateway holds in Accounts. A found row is a hint, never "connected" or
// "ready"; only an admin connection is offered one; another connection's rows never show; and the
// screen never waits for the finder.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type ClawtrateBridge,
  type ConnectionState,
  type FoundAccount,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useAccountsSection } from "../src/bots/AccountsSection.tsx";
import { Connect } from "../src/bots/Connect.tsx";
import { providerTiles } from "../src/bots/provider-tiles.ts";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const admin: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  scopes: ["operator.read", "operator.write", "operator.admin"],
  canWrite: true,
  canAdmin: true,
  gatewayId: "gateway-a",
  gatewayName: "Studio",
  target: 7,
  connectedAt: 100,
  serverVersion: "2026.10.6",
};
const writer: ConnectionState = {
  ...admin,
  scopes: ["operator.read", "operator.write"],
  canAdmin: false,
};
const bots = [{ id: "main", name: "Juniper", isDefault: true }];

const ROWS: FoundAccount[] = [
  {
    kind: "anthropic-api-key",
    provider: "anthropic",
    where: "key",
    model: "anthropic/claude-opus-5-5",
    label: "Anthropic API key",
  },
  {
    kind: "codex-cli",
    provider: "openai",
    where: "codex",
    model: "openai/gpt-6-astra",
    label: "Codex",
  },
];

function state(
  options: {
    found?: boolean;
    on?: Partial<ConnectionState>;
    accounts?: GatewayAccount[];
    /** The gateway takes no Anthropic key here, and offers an Anthropic sign-in instead. */
    noKeyForm?: boolean;
    /** The finder found Claude Code, and the gateway can switch a bot to it (#934). */
    claudeCode?: boolean;
  } = {},
): AccountsState {
  const on = { gatewayId: "gateway-a", target: 7, connectedAt: 100, ...options.on };
  return {
    ...initialAccountsState,
    status: "ready",
    labels: true,
    mainShared: true,
    readOn: { gatewayId: "gateway-a", target: 7, connectedAt: 100 },
    accounts: options.accounts ?? [],
    methods: [
      ...(options.noKeyForm
        ? [
            {
              id: "anthropic/claude-plan",
              provider: "anthropic",
              providerLabel: "Anthropic",
              label: "Claude plan",
              hint: null,
              kind: "oauth",
              flow: "paste" as const,
              billing: null,
            },
          ]
        : []),
      {
        id: "openai/openai",
        provider: "openai",
        providerLabel: "OpenAI",
        label: "OpenAI",
        hint: null,
        kind: "oauth",
        flow: "paste",
        billing: "plan" as const,
      },
    ],
    keyProviders: options.noKeyForm ? [] : [{ provider: "anthropic", hasKey: false, method: null }],
    ...(options.found === false
      ? {}
      : {
          found: {
            on: {
              gatewayId: on.gatewayId ?? null,
              target: on.target ?? 7,
              connectedAt: on.connectedAt ?? null,
            },
            rows: ROWS,
            claudeCode: options.claudeCode ? "claude-cli/claude-opus-5-5" : null,
          },
        }),
  };
}

function withBridge(child: () => ReactNode, connection: ConnectionState): string {
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info,
        getState: () => ({ connection }),
        send: () => Promise.resolve(),
      } as unknown as ClawtrateBridge,
      children: createElement(child),
    }),
  );
}

function connect(
  accounts: AccountsState,
  connection = admin,
  options: { forBot?: string; claudeWays?: boolean } = {},
): string {
  // Claude's ways open at once, as its tile opens them.
  const claude = providerTiles(
    accounts.methods,
    accounts.accounts,
    accounts.keyProviders,
    true,
  ).find((tile) => tile.key === "claude")!;
  return withBridge(
    () =>
      createElement(Connect, {
        from: options.forBot ? "settings" : "create",
        draftName: "Juniper",
        forBot: options.forBot ?? null,
        ...(options.claudeWays ? { startFound: { tile: claude } } : {}),
        accounts,
        bots: bots as never,
        connection,
        info,
        announce: () => {},
        onDone: () => {},
        onLeave: () => {},
        skipLabel: true,
        children: (view) => createElement("div", null, view.title, view.body, view.foot),
      }),
    connection,
  );
}

function accountsList(accounts: AccountsState, connection = admin): string {
  function Accounts(): ReactNode {
    const view = useAccountsSection({
      accounts,
      bots: bots as never,
      connection,
      info,
      announce: () => {},
      refreshOnOpen: false,
      toNav: null,
    }).view!;
    return createElement("div", null, view.title, view.body, view.foot);
  }
  return withBridge(Accounts, connection);
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
/** The found rows' list, alone. */
const foundList = (html: string) => /<ul[^>]*data-testid="found"[^>]*>.*?<\/ul>/s.exec(html)?.[0];

describe("found accounts in Connect an account", () => {
  it("come first, under the gateway's name, each saying only what it is", () => {
    const html = connect(state());
    const list = foundList(html)!;
    expect(text(list)).toBe("Anthropic API key OpenAI Codex");
    expect(html.indexOf("Found on Studio")).toBeLessThan(html.indexOf(list));
    expect(html.indexOf(list)).toBeLessThan(html.indexOf('aria-label="Providers"'));
    expect(list).toContain('data-found="anthropic-api-key"');
  });

  it("never say a found account is connected, signed in or ready", () => {
    const list = text(foundList(connect(state()))!);
    expect(list).not.toMatch(/connected|signed in|ready|verified|working/i);
  });

  it("never send a found key to a sign-in: with no key form for it, the key isn't offered", () => {
    const html = connect(state({ noKeyForm: true }));
    expect(foundList(html)).not.toContain('data-found="anthropic-api-key"');
    expect(foundList(html)).toContain('data-found="codex-cli"');
  });

  it("are offered to an admin connection only", () => {
    expect(foundList(connect(state(), writer))).toBeUndefined();
  });

  it("never show what was found on another connection or gateway", () => {
    expect(foundList(connect(state({ on: { connectedAt: 99 } })))).toBeUndefined();
    expect(foundList(connect(state({ on: { gatewayId: "gateway-b" } })))).toBeUndefined();
  });

  it("don't hold the step: before the finder answers, the ways to sign in show as ever", () => {
    const html = connect(state({ found: false }));
    expect(foundList(html)).toBeUndefined();
    expect(html).toContain('aria-label="Providers"');
    expect(text(html)).not.toMatch(/looking|finding|checking/i);
  });
});

describe("Claude Code's sign-in on Claude's tile", () => {
  const ways = (html: string) =>
    /<ul[^>]*aria-label="Ways to sign in to Claude"[^>]*>.*?<\/ul>/s.exec(html)?.[0];
  const forBot = { forBot: "main" };

  it("F-676: is Claude's first way, for a bot, on an admin connection where the gateway found it", () => {
    const list = ways(
      connect(state({ claudeCode: true }), admin, { ...forBot, claudeWays: true }),
    )!;
    expect(text(list)).toBe("Use Claude Code's sign-in Found on Studio API key Billed per token");
    expect(list.indexOf('data-method="claude-code"')).toBeLessThan(
      list.indexOf('data-method="api-key"'),
    );
    expect(text(list)).not.toMatch(/signed in|ready|connected/i);
  });

  it("F-676: brings Claude's tile among the plans, where it isn't otherwise", () => {
    const tile = /<button[^>]*data-tile="claude".*?<\/button>/s;
    const offered = tile.exec(connect(state({ claudeCode: true }), admin, forBot))?.[0];
    expect(offered).toBeDefined();
    expect(text(offered!)).toBe("Claude");
    expect(connect(state(), admin, forBot)).not.toMatch(tile);
  });

  it("F-676: isn't offered without admin, without a bot, unfound, or found on another connection", () => {
    const offered = (accounts: AccountsState, connection = admin, bot: string | null = "main") =>
      connect(accounts, connection, { claudeWays: true, ...(bot ? { forBot: bot } : {}) }).includes(
        'data-method="claude-code"',
      );
    expect(offered(state({ claudeCode: true }))).toBe(true);
    expect(offered(state({ claudeCode: true }), writer)).toBe(false);
    expect(offered(state({ claudeCode: true }), admin, null)).toBe(false);
    expect(offered(state())).toBe(false);
    expect(offered(state({ claudeCode: true, on: { connectedAt: 99 } }))).toBe(false);
  });

  it("F-676: the key's form says what a Claude plan needs behind its i, with no command to run", () => {
    const html = connect(state(), admin, forBot);
    const card = /<p[^>]*id="b-claude-plan-note"[^>]*>(.*?)<\/p>/s.exec(html)?.[1];
    expect(html).toContain('aria-label="About a Claude plan"');
    expect(text(card!)).toMatch(
      /Claude Code is signed in to it on the computer that runs your gateway/,
    );
    expect(text(card!)).not.toMatch(/terminal|run |login|setup-token/i);
  });
});

describe("found accounts in Accounts", () => {
  const held: GatewayAccount = {
    id: "acme:work",
    provider: "acme",
    label: "Work",
    type: "api_key",
    status: "static",
    expiresAt: null,
    kind: "key",
    made: null,
    keptBy: null,
    logoutSupported: true,
  };

  it("follow the accounts the gateway holds", () => {
    const html = accountsList(state({ accounts: [held] }));
    const list = foundList(html)!;
    expect(html.indexOf("Work")).toBeLessThan(html.indexOf(list));
    expect(text(html)).toContain("Found on Studio");
  });

  it("show with no account held yet, and not to a connection without admin", () => {
    expect(foundList(accountsList(state()))).toBeDefined();
    expect(foundList(accountsList(state(), writer))).toBeUndefined();
  });
});
