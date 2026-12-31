// A bot's Settings on the engine: where the bot runs and its usage, both the gateway's, are gone;
// with no account binding nothing waits for one, and once the engine's client fills one the
// Account and model rows show. Its sections, in order, and each row in exactly one place (#3599).
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineAgent,
  type GatewayAccount,
  type HostInfo,
  type WorkMachine,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { subscriptionNameOf } from "../../engine/src/wire/subscription-name.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { accountInSentence, accountName } from "../src/bots/words.ts";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";
import { BOT_SETTINGS_SECTIONS } from "../src/bots/settings-sections.ts";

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
  canOperate: true,
  canManage: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

function draw(
  engine: boolean,
  accountsStatus: "ready" | "error" = "ready",
  more: Partial<AccountsState> = {},
  {
    bot = BOT,
    admin = true,
    host = false,
    workMachines = [],
    engineAgents,
    access = {},
  }: {
    engineAgents?: EngineAgent[];
    /** What else the engine says of who is connected. */
    access?: Partial<ConnectionState>;
    workMachines?: WorkMachine[];
    bot?: Bot;
    admin?: boolean;
    /** The desktop's: notifications, Routines, and copy and delete. */
    host?: boolean;
  } = {},
): string {
  const connection = { ...connectionOf(engine), canManage: admin, ...access };
  const accounts = { ...initialAccountsState, status: accountsStatus, ...more };
  const state: ClawtrateState = {
    ...initialState,
    ...{ connection, accounts, bots: [bot], workMachines },
    ...(engineAgents && { engineAgents }),
  };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
    ...(host && { notifications: { subscribe: () => () => {}, get: () => new Promise(() => {}) } }),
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
        visible: true,
        announce: () => {},
        task: null,
        ...(host && { onRoutines: () => {}, onDeleteBot: () => {}, onExportBot: () => {} }),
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
      // What stays: its instructions and its memory.
      expect(html).toContain('data-bs="instructions"');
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
    expect(html).toContain('aria-label="Runs on, Codex. Open."');
    expect(html).not.toContain("codex:codex");
    expect(html).not.toContain('data-testid="account-word"');
    expect(html).toContain('data-testid="bot-job"');
    expect(html).toContain("Codex picks");
    expect(html).not.toContain("as the gateway lists them");
    // The agent's only one by its plan's name, with no line while no limit is read; no fast
    // mode, which an agent that lists no models can't run. Its agent's logo is
    // logos-in-rows.test.ts's.
    expect(html.replace(/<span class="agent-tile[^"]*"[^>]*>.*?<\/span>/, "")).toContain(
      '<span class="b-open-body b-runs-on"><span class="b-row-main"><span>Runs on</span></span><span class="b-open-value"><span>Codex</span></span></span>',
    );
    expect(html).not.toContain("Through Codex on this Mac.");
    expect(html).not.toContain("Fast mode");
    expect(html).not.toContain('data-testid="usage-row"');
    expect(html).not.toContain('data-bs="runs-on"');
  });

  it("#3775: names the agent's own model Codex picks and its effort How hard it thinks, with the levels and fast mode of the model it picks", () => {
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
    expect(html).toContain("Codex picks");
    // The default's own effort, offered: the levels its model reports.
    expect(html).toMatch(/aria-label="How hard it thinks: High" data-testid="effort-select"/);
    expect(html).toContain('data-testid="bot-fast-mode-switch"');
    expect(html).toContain("Quicker and costs more:");
    expect(html).not.toContain("gateway");

    // Fast mode left on, on a model the list doesn't say can run fast: the switch says so.
    const unlisted = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      { ...listed, bots: [{ ...SHELL.bots[0]!, model: "gpt-old", fast: true }] },
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
    expect(unlisted.bindings[0]).toMatchObject({ model: "gpt-old", fast: true });
    const left = draw(true, "ready", unlisted);
    expect(left).toMatch(/aria-checked="true"[^>]*data-testid="bot-fast-mode-switch"/);
    expect(left).toContain("gpt-old has no fast mode, so runs go at the usual speed.");
    expect(left).not.toContain("Quicker and costs more:");
  });

  it("#4240: fast mode left on says the bot's model has none, only where that is known", () => {
    const shown = (
      models: { id: string; name: string; isDefault: boolean; fast: boolean }[],
      { model = null, fast = true }: { model?: string | null; fast?: boolean } = {},
      bot = BOT,
    ) => {
      const { accounts } = foldAccounts(
        { ...initialState, connection: connectionOf(true) },
        {
          ...SHELL,
          agents: [
            {
              ...{ agent: "codex", state: "ready", modelsListed: models.length > 0 },
              models: models.map((each) => ({ ...each, efforts: [], defaultEffort: null })),
            },
          ],
          bots: [{ ...SHELL.bots[0]!, model, fast }],
        } as unknown as Parameters<typeof foldAccounts>[1],
        { gatewayId: "gw", target: 1, connectedAt: 9 },
        9,
      );
      const html = draw(true, "ready", accounts, { bot });
      return /data-testid="bot-fast-mode-line">([^<]*)</.exec(html)?.[1] ?? null;
    };
    const slow = { id: "gpt-b", name: "GPT B", isDefault: true, fast: false };
    const quick = { id: "gpt-a", name: "GPT A", isDefault: false, fast: true };
    // The agent's own pick goes by the model it runs today; nothing is known while it names none.
    const usual = "has no fast mode, so runs go at the usual speed.";
    expect(shown([slow, quick])).toBe(`GPT B ${usual}`);
    expect(shown([slow, quick], { model: "gpt-b" })).toBe(`GPT B ${usual}`);
    expect(shown([{ ...slow, isDefault: false }, quick])).toBeNull();
    expect(shown([slow, quick], { model: "gpt-a" })).toMatch(/^Quicker and costs more:/);
    // Off, there is no switch, as ever; nor while the agent has listed nothing, or for a bot on
    // another computer, whose models these aren't.
    expect(shown([slow, quick], { fast: false })).toBeNull();
    expect(shown([])).toBeNull();
    expect(shown([slow, quick], {}, { ...BOT, worksOn: "m-mini" })).toBeNull();
  });

  it("#4240: a bot on another computer is shown that computer's models, and this one's until they are known", () => {
    const row = (id: string, more: Partial<CatalogModel> = {}): CatalogModel => ({
      ...{ provider: "codex", id, name: id === "default" ? "Codex picks" : id },
      ...{ available: true, levels: [], defaultLevel: null, supportsFast: true, ...more },
    });
    const slow = { supportsFast: false, levels: ["low"] };
    const there = [row("default", { today: "GPT X", ...slow }), row("GPT X", slow)];
    const shown = (models?: CatalogModel[]) => {
      const { accounts } = foldAccounts(
        { ...initialState, connection: connectionOf(true) },
        { ...SHELL, bots: [{ ...SHELL.bots[0]!, fast: true, worksOn: "m1" }] },
        { gatewayId: "gw", target: 1, connectedAt: 9 },
        9,
      );
      const here = { ...accounts, models: [row("default"), row("GPT A")] };
      const garden = { id: "m1", name: "Garden Mac", connected: true, lastSeenAt: 9 };
      return draw(true, "ready", here, {
        bot: { ...BOT, worksOn: "m1" },
        workMachines: [{ ...garden, ...(models && { models }) }],
      });
    };
    const known = shown(there);
    expect(known).toContain('data-testid="effort-select"');
    expect(known).toContain("GPT X has no fast mode, so runs go at the usual speed.");
    // Not said, or of another agent's program alone: this Mac's, and nothing against its fast mode.
    for (const models of [undefined, there.map((each) => ({ ...each, provider: "claude" }))]) {
      const unknown = shown(models);
      expect(unknown).not.toContain('data-testid="effort-select"');
      expect(unknown).not.toContain("has no fast mode");
    }
  });

  it("#4240: a bot on an added subscription is shown that one's own models, not its agent's", () => {
    const listed = (id: string, name: string, efforts: string[], fast: boolean) => ({
      modelsListed: true,
      models: [{ id, name, isDefault: true, efforts, defaultEffort: efforts[0] ?? null, fast }],
    });
    const { accounts } = foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      {
        ...SHELL,
        agents: [{ agent: "codex", state: "ready", ...listed("gpt-a", "GPT A", [], false) }],
        subscriptions: [
          ...SHELL.subscriptions,
          {
            ...{
              id: "w1",
              agent: "codex",
              name: "Work",
              isDefault: false,
              limits: null,
              out: null,
            },
            ...listed("gpt-c", "GPT C", ["low", "high"], true),
          },
        ],
        bots: [{ ...SHELL.bots[0]!, subscription: "w1", model: "gpt-c", effort: "high" }],
      } as unknown as Parameters<typeof foldAccounts>[1],
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    );
    const html = draw(true, "ready", accounts);
    expect(html).toMatch(/aria-label="Model: GPT C"/);
    expect(html).toMatch(/aria-label="How hard it thinks: High" data-testid="effort-select"/);
    expect(html).toContain('data-testid="bot-fast-mode-switch"');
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
    expect(html).toContain('aria-label="Model: Codex picks"');
    expect(html).toMatch(/<h3 class="b-tabgroup"[^>]*>Model<\/h3>/);
    expect(html).not.toContain("<small>Model</small>");
  });

  it("F-042: Permissions holds Ask before changes and comes before Model, which holds the model menu", () => {
    const html = draw(true, "ready", bound());
    const groups = html.split(/<h3 class="b-tabgroup"[^>]*>/);
    expect(groups.slice(1).map((group) => group.split("</h3>")[0])).toEqual([
      "Instructions",
      "Permissions",
      "Model",
      "More",
      "Skills",
    ]);
    expect(groups[2]).toContain('data-testid="bot-ask-first"');
    expect(groups[3]).toContain('data-testid="model-select"');
  });

  it("is a switch on the engine, on exactly while the bot's record says it asks", () => {
    const off = draw(true, "ready", bound(), { bot: { ...BOT, permissions: "full" } });
    expect(off).toContain("Ask before changes");
    expect(off).toContain(
      "Ada can change or delete files and run commands without checking with you. A change here applies from the next run.",
    );
    expect(off).not.toContain("Ada asks before");
    expect(switchOf(off)).toContain('aria-checked="false"');
    expect(switchOf(off)).not.toContain("disabled");
    const on = draw(true, "ready", bound(), { bot: { ...BOT, permissions: "ask" } });
    expect(switchOf(on)).toContain('aria-checked="true"');
    expect(on).toContain(
      "Ada asks before it changes anything or runs a command that changes something, unless that was already allowed. A change here applies from the next run.",
    );
  });

  it("#6994: while a bot asks, the switch says which commands its agent asks about", () => {
    const said = (agent: string) => {
      const { bindings, ...more } = bound();
      const on = { ...more, bindings: bindings.map((each) => ({ ...each, provider: agent })) };
      const html = draw(true, "ready", on, { bot: { ...BOT, permissions: "ask" } });
      return /data-testid="bot-ask-first-line"[^>]*>([^<]*)/.exec(html)?.[1];
    };
    // OpenCode asks before every command, also one that changes nothing.
    expect(said("opencode")).toBe(
      "Ada asks before it changes anything or runs a command. A change here applies from the next run.",
    );
    for (const agent of ["codex", "claude"])
      expect(said(agent)).toBe(
        "Ada asks before it changes anything or runs a command that changes something, unless that was already allowed. A change here applies from the next run.",
      );
  });

  it("#7034: while a bot asks, the switch says that it changes entries in its apps unasked, only where that is so", () => {
    const line =
      "It can change entries in its apps without asking. In a saved app, you can undo that under What changed.";
    const says = (bot: Partial<Bot> = {}, access: Partial<ConnectionState> = {}) =>
      draw(true, "ready", bound(), {
        bot: { ...BOT, permissions: "ask", ...bot },
        access: { apps: true, ...access },
      }).includes(line);
    expect(says()).toBe(true);
    // A Member can undo it too: they change entries in every app.
    expect(says({}, { canManage: false, cantRunComputer: true })).toBe(true);
    // No apps there, somebody who couldn't undo it, or a bot that doesn't ask.
    expect(says({}, { apps: false })).toBe(false);
    expect(says({}, { canManage: false, canOperate: false })).toBe(false);
    expect(says({}, { canManage: false, onlyReads: true })).toBe(false);
    expect(says({ permissions: "full" })).toBe(false);
    // Its rules have it ask about them after all, or keep them from it.
    expect(says({ askFirst: ["mcp__clawtrate__change_app_records"] })).toBe(false);
    expect(says({ rules: { deny: ["mcp__clawtrate"], status: { deny: {} } } })).toBe(false);
    expect(says({ askFirst: ["mcp__clawtrate__message_bot"] })).toBe(true);
  });

  it("#5467: says what to update while the bot's program here is too old to ask", () => {
    const { accounts, ...more } = bound();
    const old = accounts.map((each) => ({ ...each, programNeeds: "asks" as const }));
    const line = "Update Codex on this Mac to use Ask before changes.";
    const drawn = (bot: Bot) => draw(true, "ready", { ...more, accounts: old }, { bot });
    expect(drawn(BOT)).toContain(line);
    // What is known is of the program here, not of the one where the bot works.
    expect(drawn({ ...BOT, worksOn: "m1" })).not.toContain(line);
    expect(draw(true, "ready", bound())).not.toContain(line);
  });

  it("a bot that asks where its agent can't yet has its switch on with the reason, and one with full access can't turn it on", () => {
    const { accounts, ...more } = bound();
    // Its program is too old to ask as well: an update of it wouldn't help here.
    const both = { asksNotYet: true, programNeeds: "asks" } as const;
    const cant = accounts.map((each) => ({ ...each, ...both }));
    const row = { agent: "codex", state: "ready", programNeeds: "asks", canUpdate: true };
    const engineAgents = [row as EngineAgent];
    const drawn = (bot: Partial<Bot>) =>
      draw(
        ...([true, "ready", { ...more, accounts: cant }] as const),
        ...[{ bot: { ...BOT, ...bot }, engineAgents }],
      ).replaceAll("&#x27;", "'");
    const fact = "Asking before changes doesn't work with Codex on Windows yet.";
    const asks = drawn({ permissions: "ask" });
    expect(asks).toContain(`${fact} Choose another agent, or give Ada full access.`);
    expect(switchOf(asks)).toContain('aria-checked="true"');
    expect(switchOf(asks)).not.toContain("disabled");
    expect(asks).not.toContain('data-testid="agent-update"');
    const full = drawn({ permissions: "full" });
    expect(full).toContain(fact);
    expect(full).not.toContain("Choose another agent");
    expect(switchOf(full)).toContain('aria-checked="false"');
    expect(switchOf(full)).toContain("disabled");
    // What counts is the computer the bot works on.
    expect(drawn({ permissions: "ask", worksOn: "m1" })).not.toContain(fact);
  });

  it("#5658: has Update under that line, only for a bot that works here", () => {
    const { accounts, ...more } = bound();
    const old = accounts.map((each) => ({ ...each, programNeeds: "asks" as const }));
    const row = { agent: "codex", state: "ready", programNeeds: "asks", canUpdate: true };
    const engineAgents = [row as EngineAgent];
    const has = (bot: Partial<Bot>) =>
      draw(
        true,
        "ready",
        { ...more, accounts: old },
        { bot: { ...BOT, ...bot }, engineAgents },
      ).includes('data-testid="agent-update"');
    expect(has({ permissions: "ask" })).toBe(true);
    expect(has({ permissions: "ask", worksOn: "m1" })).toBe(false);
  });

  it("#5658: too old for any bot, a line under what it runs on says so, with Update, only for a bot that works here", () => {
    const { accounts, ...more } = bound();
    const old = accounts.map((each) => ({ ...each, programNeeds: "runs" as const }));
    const row = { agent: "codex", state: "ready", programNeeds: "runs", canUpdate: true };
    const engineAgents = [row as EngineAgent];
    const html = (bot: Partial<Bot>) =>
      draw(...([true, "ready", { ...more, accounts: old }] as const), {
        bot: { ...BOT, ...bot },
        engineAgents,
      });
    const line = "needs an update, so it can";
    for (const permissions of ["ask", "full"] as const) {
      const here = html({ permissions });
      expect(here.split('data-testid="agent-update"')).toHaveLength(2);
      expect(here.split(line)).toHaveLength(2);
      expect(here.indexOf(line)).toBeLessThan(here.indexOf('data-testid="agent-update"'));
    }
    const there = html({ worksOn: "m1" });
    expect(there).not.toContain('data-testid="agent-update"');
    expect(there).not.toContain(line);
  });

  it("#5658: one that left nothing that starts has Try again and the person's command under that line", () => {
    const { accounts, ...more } = bound();
    const old = accounts.map((each) => ({ ...each, programNeeds: "asks" as const }));
    const row = {
      ...{ agent: "codex", state: "ready", programNeeds: "asks", canUpdate: true },
      ...{ updateBroke: true, updateCommand: "a command" },
    };
    const engineAgents = [row as EngineAgent];
    const html = draw(true, "ready", { ...more, accounts: old }, { bot: BOT, engineAgents });
    for (const each of [
      "now it doesn",
      "Try again",
      "Other ways",
      "After the update, press Check again.",
    ])
      expect(html).toContain(each);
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

  it("#4119: a named subscription's plan starts lower-case there too, and its own name and another agent's never do", () => {
    const both = (agent: string, name: string) =>
      (["start", "inside"] as const).map((place) =>
        subscriptionNameOf(agent, name, place).replaceAll("\u00a0", " "),
      );
    expect(both("codex", "Side")).toEqual(["Your ChatGPT plan · Side", "your ChatGPT plan · Side"]);
    expect(both("claude", "Your Team")).toEqual([
      "Your Claude plan · Your Team",
      "your Claude plan · Your Team",
    ]);
    expect(both("opencode", "Side")).toEqual(["OpenCode · Side", "OpenCode · Side"]);
  });
});

describe("#3599: one settings screen per bot", () => {
  const bound = () =>
    foldAccounts(
      { ...initialState, connection: connectionOf(true) },
      SHELL,
      { gatewayId: "gw", target: 1, connectedAt: 9 },
      9,
    ).accounts;
  const BOUND_BOT: Bot = { ...BOT, permissions: "ask", usesProfile: true, canUseMac: false };
  const sections = (html: string) =>
    [...html.matchAll(/<section class="b-section" aria-label="([^"]+)">/g)].map((each) => each[1]);
  const count = (html: string, marker: string) => html.split(marker).length - 1;

  it("#3599: the sections run Instructions, Memory, Permissions, Model, Notifications, Routines, then More", () => {
    const html = draw(true, "ready", bound(), { bot: BOUND_BOT, host: true });
    expect(sections(html)).toEqual([...BOT_SETTINGS_SECTIONS]);
    const more = html.indexOf('<h3 class="b-tabgroup">More</h3>');
    expect(more).toBeGreaterThan(html.indexOf('aria-label="Routines"'));
    // The page opens on Instructions: what the bot is for, How it works and Personality.
    const first = html.split('<section class="b-section"')[1]!;
    for (const marker of [
      'data-testid="bot-job"',
      'data-bs="instructions"',
      'data-bs="personality"',
    ])
      expect(first).toContain(marker);
  });

  it("#3599: every row of the bot's settings is drawn exactly once, in its section", () => {
    const html = draw(true, "ready", bound(), { bot: BOUND_BOT, host: true });
    const part = (name: string) =>
      html.split(`aria-label="${name}">`)[1]!.split('<section class="b-section"')[0]!;
    const rows: [string, string][] = [
      ["Instructions", 'data-testid="bot-job"'],
      ["Instructions", 'data-bs="instructions"'],
      ["Instructions", 'data-bs="personality"'],
      ["Memory", 'data-bs="memory"'],
      ["Memory", 'data-testid="bot-uses-profile"'],
      ["Permissions", 'data-testid="bot-ask-first"'],
      ["Permissions", 'data-bs="rules"'],
      ["Model", 'data-bs="account"'],
      ["Model", 'data-testid="model-select"'],
      ["Routines", 'data-bs="routines"'],
    ];
    for (const [section, marker] of rows) {
      expect(count(html, marker), marker).toBe(1);
      expect(part(section), marker).toContain(marker);
    }
    // After the sections: who may message the bot, then copy and delete.
    const more = html.split('<h3 class="b-tabgroup">More</h3>')[1]!;
    for (const marker of ['data-testid="bot-messages"', '<h3 class="b-tabgroup">Manage</h3>']) {
      expect(count(html, marker), marker).toBe(1);
      expect(more, marker).toContain(marker);
    }
  });

  it("#3599: with no binding yet, the sections that need none are drawn in the same order", () => {
    const html = draw(true, "ready", {}, { bot: BOUND_BOT, host: true });
    expect(sections(html)).toEqual(["Instructions", "Memory", "Notifications", "Routines"]);
    for (const marker of ['data-bs="instructions"', 'data-bs="memory"', 'data-bs="routines"'])
      expect(count(html, marker), marker).toBe(1);
  });
});
