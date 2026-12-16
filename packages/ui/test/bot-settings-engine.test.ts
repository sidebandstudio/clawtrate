// A bot's Settings tab on the engine: where the bot runs and its usage, both the gateway's, are
// gone; with no account binding nothing waits for one, and once the engine's client fills one the
// Account, model and "What it's for" rows show.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { accountInSentence, accountName } from "../src/bots/words.ts";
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

const BOT: Bot = {
  id: "ada",
  name: "Ada",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};

/** The engine's shell as its client folds it (#2089): Ada on Codex's default subscription. */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [
    {
      id: "ada",
      name: "Ada",
      picture: null,
      agent: "codex",
      model: null,
      effort: null,
      subscription: "codex",
      createdAt: 1,
      status: "ready",
      failure: null,
      nameBy: null,
    },
  ],
  subscriptions: [
    { id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null, out: null },
  ],
  agents: [{ agent: "codex", state: "ready" }],
} as unknown as Parameters<typeof foldAccounts>[1];

const GATEWAY_CODEX: GatewayAccount = {
  id: "codex:codex",
  provider: "codex",
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
};

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;

const connectionOf = (engine: boolean): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canWrite: true,
  canAdmin: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

function draw(
  engine: boolean,
  accountsStatus: "ready" | "error" = "ready",
  more: Partial<AccountsState> = {},
  { bot = BOT, admin = true }: { bot?: Bot; admin?: boolean } = {},
): string {
  const connection = { ...connectionOf(engine), canAdmin: admin };
  const accounts = { ...initialAccountsState, status: accountsStatus, ...more };
  const state: ClawtrateState = { ...initialState, connection, accounts, bots: [bot] };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(BotSettingsWithUsage, {
        bot,
        accounts,
        bots: [bot],
        tasks: [],
        transcripts: {},
        connection,
        info,
        visible: true,
        announce: () => {},
        task: null,
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null });
  // The model menu measures the window it opens in.
  vi.stubGlobal("innerHeight", 900);
});

describe("a bot's Settings on the engine", () => {
  it("waits for no binding, and has no Runs on or Usage row", () => {
    for (const html of [draw(true), draw(true, "error")]) {
      expect(html).not.toContain('data-testid="settings-loading"');
      expect(html).not.toContain("Couldn't load Ada's settings");
      expect(html).not.toContain('data-testid="usage-row"');
      expect(html).not.toContain('data-bs="runs-on"');
      expect(html).not.toContain("gateway");
      // What stays: its memory. Its instructions are the Work pane's Instructions tab.
      expect(html).not.toContain('data-bs="instructions"');
      expect(html).toContain('data-bs="memory"');
      // Nothing of the bot's account or model while there is no binding to draw them from.
      expect(html).not.toContain('data-bs="account"');
    }
  });

  it("shows the Runs on, model and What it's for rows once the engine fills the bot's binding", () => {
    // The binding as the engine's client folds it from its shell.
    const folded = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      SHELL,
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
    expect(folded.bindings).toHaveLength(1);
    const html = draw(true, "ready", folded);
    expect(html).not.toContain('aria-label="Account:');
    expect(html).toContain('data-bs="subscription"');
    expect(html).toContain('aria-label="Runs on, Codex\u00a0·\u00a0Default. Open."');
    expect(html).not.toContain("codex:codex");
    expect(html).not.toContain('data-testid="account-word"');
    expect(html).toContain('data-testid="bot-job"');
    expect(html).toContain("Codex's default");
    expect(html).not.toContain("as the gateway lists them");
    // The agent's own as Default while it reports no plan, with no line while no limit is read; no fast
    // mode, which an agent that lists no models can't run. Its agent's logo is
    // logos-in-rows.test.ts's.
    expect(html.replace(/<span class="agent-tile[^"]*"[^>]*>.*?<\/span>/, "")).toContain(
      '<span class="b-open-body b-runs-on"><span class="b-row-main"><span>Runs on</span></span><span class="b-open-value"><span>Codex\u00a0·\u00a0Default</span></span></span>',
    );
    expect(html).not.toContain("Through Codex on this Mac.");
    expect(html).not.toContain("Fast mode");
    expect(html).not.toContain('data-testid="usage-row"');
    expect(html).not.toContain('data-bs="runs-on"');
  });

  it("offers the effort and fast mode of the model an agent lists as its default", () => {
    const listed = {
      ...SHELL,
      agents: [
        {
          agent: "codex",
          state: "ready",
          modelsListed: true,
          models: [
            {
              id: "gpt-a",
              name: "GPT A",
              isDefault: true,
              efforts: ["low", "high"],
              defaultEffort: "high",
              fast: true,
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof foldAccounts>[1];
    const folded = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      listed,
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
    const html = draw(true, "ready", folded);
    expect(html).toContain("Codex's default");
    // The default's own effort, offered: the levels its model reports.
    expect(html).toMatch(/aria-label="Effort: High" data-testid="effort-select"/);
    expect(html).toContain('data-testid="bot-fast-mode-switch"');
    expect(html).toContain("Quicker and costs more:");
    expect(html).not.toContain("gateway");

    // Fast mode left on, on a model the list doesn't say can run fast: no switch beside it.
    const unlisted = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      { ...listed, bots: [{ ...SHELL.bots[0]!, model: "gpt-old", fast: true }] },
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
    expect(unlisted.bindings[0]).toMatchObject({ model: "gpt-old", fast: true });
    expect(draw(true, "ready", unlisted)).not.toContain('data-testid="bot-fast-mode-switch"');
  });

  it("draws no Effort control for a model that reports no levels: Model takes the row", () => {
    const models = (efforts: string[]) =>
      ({
        ...SHELL,
        agents: [
          {
            agent: "codex",
            state: "ready",
            modelsListed: true,
            models: [{ id: "gpt-a", name: "GPT A", isDefault: true, efforts, fast: false }],
          },
        ],
      }) as unknown as Parameters<typeof foldAccounts>[1];
    const folded = (efforts: string[]) =>
      foldAccounts(
        { ...initialState, connection: connectionOf(true) },
        models(efforts),
        { gatewayId: "gw", target: 1, connectedAt: 9 },
        9,
      ).accounts;
    const drawn = (efforts: string[]) => draw(true, "ready", folded(efforts));
    const none = drawn([]);
    expect(none).toContain('data-testid="model-select"');
    expect(none).not.toContain('data-testid="effort-select"');
    expect(none).not.toContain("Not offered");
    expect(none).toContain('<div class="b-pair" data-alone="true">');
    const levels = drawn(["low", "high"]);
    expect(levels).toContain('data-testid="effort-select"');
    expect(levels).toContain('<div class="b-pair">');
  });
});

describe("Model and permissions", () => {
  const bound = () =>
    foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      SHELL,
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
  const switchOf = (html: string) =>
    /<button[^>]*data-testid="bot-ask-first-switch"[^>]*>/.exec(html)?.[0] ?? null;

  it("F-042: the Model heading names the picker once and the picker keeps its accessible name", () => {
    const html = draw(true, "ready", bound());
    expect(html).toContain('aria-label="Model: Codex\'s default"');
    expect(html).toContain('<h3 class="b-tabgroup">Model</h3>');
    expect(html).not.toContain("<small>Model</small>");
  });

  it("F-042: Permissions follows Model and contains Ask before changes, then More starts with Memory", () => {
    const html = draw(true, "ready", bound());
    const groups = html.split('<h3 class="b-tabgroup">');
    expect(groups.slice(1).map((group) => group.split("</h3>")[0])).toEqual([
      "About",
      "Model",
      "Permissions",
      "More",
    ]);
    expect(groups[2]).toContain('data-testid="model-select"');
    expect(groups[3]).toContain('data-testid="bot-ask-first"');
    expect(groups[4]).toContain('data-bs="memory"');
  });

  it("is a switch on the engine, on exactly while the bot's record says it asks", () => {
    const off = draw(true, "ready", bound(), { bot: { ...BOT, permissions: "full" } });
    expect(off).toContain("Ask before changes");
    expect(off).toContain(
      "Ada asks you before it changes anything or runs a command that changes something.",
    );
    expect(switchOf(off)).toContain('aria-checked="false"');
    expect(switchOf(off)).not.toContain("disabled");
    const on = draw(true, "ready", bound(), { bot: { ...BOT, permissions: "ask" } });
    expect(switchOf(on)).toContain('aria-checked="true"');
  });

  it("is disabled for a viewer who can't manage the bot, and shows its state", () => {
    const html = draw(true, "ready", bound(), {
      bot: { ...BOT, permissions: "ask" },
      admin: false,
    });
    expect(switchOf(html)).toContain('aria-checked="true"');
    // As the model menu is: on the engine a device's access is given, so no line asks for more.
    expect(switchOf(html)).toContain("disabled");
    expect(/<button[^>]*data-testid="model-select"[^>]*>/.exec(html)?.[0]).toContain("disabled");
  });
});

describe("an account inside a sentence", () => {
  it("starts the engine's plan title lower-case, and keeps a name a person gave or a gateway's", () => {
    const folded = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      SHELL,
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
    const plan = folded.accounts[0]!;
    expect(accountName(plan, folded)).toBe("Your ChatGPT plan");
    expect(accountInSentence(plan, folded)).toBe("your ChatGPT plan");
    const work = { ...plan, label: "Work", title: "Work" };
    expect(accountInSentence(work, folded)).toBe("Work");
    const gateway = { ...initialAccountsState, accounts: [GATEWAY_CODEX], labels: true };
    expect(accountInSentence(GATEWAY_CODEX, gateway)).toBe(accountName(GATEWAY_CODEX, gateway));
  });
});
