// New bot and first-bot setup on the engine: each account in its own words, the one model as
// words, an account that can't answer saying why and not chosen, and nothing of the gateway's.
// The same dialog on a gateway is the control.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineAgent,
  type GatewayAccount,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { saveForm, takeForm } from "../src/bots/bot-forms.ts";
import { firstDraft } from "../src/bots/first-request.ts";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";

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

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };

const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  ...more,
});

const model = (provider: string, name: string) => ({
  provider,
  id: "default",
  name,
  available: true,
  levels: [],
  defaultLevel: null,
});

/** What `agent` lists: its own pick, and on OpenCode the model that is, which a first bot is shown. */
const picksOf = (agent: string, name: string) =>
  agent === "opencode"
    ? [
        { ...model(agent, name), today: "Studio", startingModelId: "studio/standard" },
        { ...model(agent, "Studio"), id: "studio/standard" },
      ]
    : [model(agent, name)];

const CODEX = account("codex:codex", {
  title: "Your ChatGPT plan",
  detail: "Through Codex on this Mac.",
});
const CLAUDE = account("claude:claude", {
  title: "Your Claude plan",
  detail: "Through Claude Code on this Mac.",
  status: "not-found",
});
const WORK = account("codex:w1", {
  label: "Work",
  title: "Work",
  detail: "Through Codex on this Mac.",
  status: "missing",
});

const accountsOf = (list: GatewayAccount[], more: Partial<AccountsState> = {}): AccountsState => ({
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  readOn: READ,
  labels: true,
  accounts: list,
  models: [model("codex", "Codex picks"), model("claude", "Claude Code picks")],
  ...more,
});

const connectionOf = (engine: boolean, more: Partial<ConnectionState> = {}): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: READ.gatewayId,
  target: READ.target,
  connectedAt: READ.connectedAt,
  canOperate: true,
  canManage: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
  ...more,
});

/** A bridge whose store holds `state`, as the dialog's props are read from it. */
const bridgeOf = (state: ClawtrateState) =>
  ({
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
  }) as unknown as ClawtrateBridge;

/** The computer's row of an OpenCode as old as its account says, which the engine can update. */
const oldRow = (programNeeds: "runs" | "asks") =>
  ({ agent: "opencode", state: "ready", programNeeds, canUpdate: true }) as EngineAgent;

/** The dialog as drawn first: either step of New bot, or first-bot setup. */
function draw(
  {
    engine,
    first = false,
    chosen = null,
    permissions,
    step = "account",
  }: {
    engine: boolean;
    first?: boolean;
    chosen?: string | null;
    permissions?: "ask" | "full" | undefined;
    step?: "look" | "account";
  },
  list: GatewayAccount[] = [CODEX, CLAUDE, WORK],
  more: {
    accounts?: Partial<AccountsState>;
    connection?: Partial<ConnectionState>;
    homes?: BotHome[];
    botHomes?: BotHome[];
    botHomeId?: string;
    canSetUp?: boolean;
    choice?: ClawtrateState["freeModelChoice"];
    model?: string;
    request?: string;
    engineAgents?: EngineAgent[];
  } = {},
) {
  // First setup keeps the person's choice for the gateway it was made on.
  if (first && chosen)
    remember(firstDraft(READ.gatewayId), {
      target: READ.target,
      url: "ws://127.0.0.1:1/ws",
      gatewayId: READ.gatewayId,
      name: "Juniper",
      account: chosen,
      ...(permissions && { permissions }),
    });
  if (!first)
    remember("new-bot", {
      draft: {
        name: "Ada",
        job: "Keeps my reading list.",
        picture: null,
        account: chosen,
        model: chosen ? (more.model ?? "default") : null,
        request: more.request,
        effort: null,
        ...(permissions && { permissions }),
      },
      step,
    });
  const accounts = accountsOf(list, more.accounts);
  const connection = connectionOf(engine, more.connection);
  const { botHomes, botHomeId, engineAgents } = more;
  const state = {
    ...initialState,
    accounts,
    connection,
    ...(more.homes && { botHomeId: more.homes[0]!.id, botHomes: more.homes }),
    ...(botHomes && { botHomes }),
    ...(botHomeId && { botHomeId }),
    ...(more.choice && { freeModelChoice: more.choice }),
    ...(engineAgents && { engineAgents }),
  };
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridgeOf(state),
      children: createElement(NewBot, {
        state,
        info: { readOnly: false } as never,
        first,
        canSetUp: more.canSetUp ?? false,
        onClose: () => {},
        onCreated: () => {},
      }),
    }),
  );
}

/** Each radio row: its name as spoken, whether it is chosen, and whether it can be. */
const radios = (html: string) =>
  [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map(([tag]) => ({
    name: /aria-label="([^"]*)"/.exec(tag)?.[1]?.replaceAll("&#x27;", "'"),
    checked: tag.includes('aria-checked="true"'),
    disabled: tag.includes('aria-disabled="true"'),
  }));

/** The waiting line, with its pulsing dot, as it is said. */
const wait = (html: string) =>
  /<p class="b-wait" role="status"><span[^>]*><\/span>([^<]*)<\/p>/
    .exec(html)?.[1]
    ?.replaceAll("&#x27;", "'") ?? null;

const create = (html: string) => /<button[^>]*data-testid="create"[^>]*>/.exec(html)?.[0];

/** The line under Create, said as it changes. */
const createLine = (html: string) =>
  /<p class="b-hint" role="status"[^>]*>([^<]*)<\/p>/
    .exec(html.slice(html.indexOf('data-testid="create"')))?.[1]
    ?.replaceAll("&#x27;", "'") ?? null;

/** The rows that take the tab stop. */
const tabStops = (html: string) =>
  [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].filter(([tag]) =>
    tag.includes('tabindex="0"'),
  ).length;

const GATEWAY_LINES = [
  "Let the gateway choose",
  "let the gateway choose",
  "The sign-in stays on your gateway",
  "Connect another account",
  "Connect an account",
  "test message",
  "as the gateway lists them",
];

// The dialog keeps the control that opened it: none here.
beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null });
  // The window runs on a Mac.
  vi.stubGlobal("navigator", { platform: "MacIntel" });
});
afterEach(() => {
  remember("new-bot", null);
  remember(firstDraft(READ.gatewayId), null);
});

describe("New bot on the engine", () => {
  it("shows an agent that couldn't be checked as such, not chosen, with Check again", () => {
    // Unchecked, the engine's line doesn't place Codex on this Mac.
    const unchecked = { ...CODEX, status: "unchecked", detail: "Through Codex." };
    const html = draw({ engine: true }, [unchecked]).replaceAll("&#x27;", "'");
    expect(radios(html)).toEqual([
      {
        name: "Codex, Couldn't check Codex.",
        checked: false,
        disabled: true,
      },
    ]);
    expect(html).toContain('aria-label="Check again for Codex"');
    expect(html).toContain(">Check again</button>");
    for (const offer of ["Not on this Mac", "Not signed in", "Install", "Sign in"])
      expect(html).not.toContain(offer);
    expect(draw({ engine: true })).not.toContain("Check again");
    // Chosen before it couldn't be checked: the line under Create says why it's off.
    const chosen = draw({ engine: true, chosen: "codex:codex" }, [unchecked]);
    expect(createLine(chosen)).toBe("Couldn't check Codex.");
    expect(create(chosen)).toContain("disabled");
  });

  describe("with OpenCode found with only its own free models", () => {
    const free = account("opencode:opencode", {
      title: "OpenCode",
      detail: "Through OpenCode on this Mac.",
      status: "unknown",
      freeModels: "offered",
    });
    const models = { accounts: { models: [model("opencode", "OpenCode picks")] } };
    const OWNERS = "Not set up. Only the owner can do this.";

    it("#5467: until they are chosen it can't be chosen, and Set up beside it leads to that step", () => {
      for (const first of [false, true]) {
        const html = draw({ engine: true, first }, [CODEX, free], { ...models, canSetUp: true });
        const row = radios(html).find(({ name }) => name?.startsWith("OpenCode"));
        expect(row).toEqual({ name: "OpenCode, Not set up", checked: false, disabled: true });
        expect(html).toMatch(/<button[^>]*aria-label="Set up OpenCode"[^>]*>Set up<\/button>/);
        expect(html).not.toContain(OWNERS);
      }
      // Alone, it is never picked for the person, and Create stays off.
      for (const first of [false, true]) {
        const alone = draw({ engine: true, first }, [free], { ...models, canSetUp: true });
        expect(radios(alone).map(({ checked }) => checked)).toEqual([false]);
        expect(createLine(alone)).toBe("No agent is ready on this Mac yet.");
      }
      const held = draw({ engine: true, chosen: free.id }, [free], { ...models, canSetUp: true });
      expect(create(held)).toContain("disabled");
    });

    it("#5467: a person who isn't an Owner is told so, with nothing to press", () => {
      const html = draw({ engine: true }, [CODEX, free], {
        ...models,
        connection: { cantRunComputer: true },
      });
      expect(radios(html).find(({ name }) => name?.startsWith("OpenCode"))?.name).toBe(
        `OpenCode, ${OWNERS}`,
      );
      expect(html).toContain(`>${OWNERS}<`);
      expect(html).not.toContain(">Set up<");
    });

    it("#5467: once they are chosen, or it is signed in to a provider, a bot can start on it, the first one too", () => {
      const { freeModels: _freeModels, ...open } = free;
      for (const first of [false, true]) {
        const html = draw({ engine: true, first, chosen: open.id }, [open], {
          ...models,
          canSetUp: true,
        });
        expect(radios(html)[0]).toEqual({ name: "OpenCode", checked: true, disabled: false });
        expect(create(html)).toBeDefined();
        expect(html).not.toContain(">Set up<");
      }
      expect(radios(draw({ engine: true, first: true }, [open], models))[0]?.checked).toBe(true);
    });
  });

  describe("a connected OpenCode that also lists free models", () => {
    const open = account("opencode:opencode", { title: "OpenCode", status: "ok" });
    const free = {
      ...model("opencode", "Demo Free"),
      id: "opencode/demo-free",
      note: "Free. Its maker may use your chats.",
    };
    const standard = { ...model("opencode", "Studio Standard"), id: "studio/standard" };
    const form = (options: Parameters<typeof draw>[2] = {}, starts: { id: string } = free) =>
      draw({ engine: true, chosen: open.id }, [open], {
        canSetUp: true,
        accounts: {
          models: [
            { ...model("opencode", "OpenCode picks"), startingModelId: starts.id },
            standard,
            free,
          ],
        },
        ...options,
      });

    it("#6461: creation and the first request wait for permission when the default is free", () => {
      const html = form({ request: "Plan my trip." });
      expect(html).toContain("Demo Free");
      expect(html).toContain("may use your chats");
      expect(html).toContain("on this Mac");
      expect(html).toContain(">Enable free models</button>");
      expect(create(html)).toContain("disabled");
      expect(html).toMatch(/<button[^>]*disabled[^>]*>Create and ask<\/button>/);
      expect(html).toContain("Plan my trip.");
      expect(create(form({ choice: "chosen" }))).not.toContain("disabled");
      expect(create(form({ choice: "legacy" }))).not.toContain("disabled");
    });

    it("#8632: a person without permission sees who can enable free models and can still pick a paid model", () => {
      const blocked = form({ model: free.id, canSetUp: false }, standard);
      expect(blocked).toContain("Only the owner can enable free models.</p>");
      expect(blocked).not.toContain(">Enable free models</button>");
      expect(create(blocked)).toContain("disabled");
      expect(create(form({ model: standard.id, canSetUp: false }, standard))).not.toContain(
        "disabled",
      );
    });

    it("#6461: naming a free model also waits, and someone who cannot enable it can still choose another", () => {
      const html = form({ model: free.id, canSetUp: false }, standard);
      expect(html).toContain("Only the owner");
      expect(html).not.toContain(">Enable free models</button>");
      expect(create(html)).toContain("disabled");
      const member = form({ model: free.id, connection: { cantRunComputer: true } }, standard);
      expect(member).not.toContain(">Enable free models</button>");
      expect(create(member)).toContain("disabled");
      const connected = form({ model: standard.id });
      expect(connected).toContain("Studio Standard");
      expect(connected).not.toContain(">Enable free models</button>");
      expect(create(connected)).not.toContain("disabled");
    });

    it("#6461: a model chosen before reconnect stays selected, or asks for another if it has gone", () => {
      const html = form({ model: "studio/former" });
      expect(html).toContain("Choose another model");
      expect(create(html)).toContain("disabled");
      const ready = form({}, standard);
      expect(ready).toContain("Studio Standard");
      expect(create(ready)).not.toContain("disabled");
    });
  });

  it("#5467: an OpenCode no bot runs on yet can't be chosen, and the line under Create says why", () => {
    const list = [
      CODEX,
      account("opencode:opencode", {
        ...{ title: "OpenCode", detail: "Through OpenCode on this Mac.", status: "unknown" },
        programUntried: 2,
      }),
    ];
    const models = { accounts: { models: [model("opencode", "OpenCode picks")] } };
    expect(radios(draw({ engine: true }, list, models))).toContainEqual({
      ...{ name: "OpenCode, Version 2 doesn't work yet", checked: false, disabled: true },
    });
    const held = draw({ engine: true, chosen: "opencode:opencode" }, list, models);
    expect(createLine(held)).toBe("OpenCode 2 can't run this bot yet.");
    expect(create(held)).toContain("disabled");
  });

  describe("New bot before Next", () => {
    const look = { engine: true, step: "look", chosen: "codex:codex" } as const;
    const free =
      "It can change or delete files and run commands on this Mac without checking with you.";
    const besideJob = (html: string) => {
      expect(html).toContain(">Next</button>");
      expect(html.match(/data-testid="permission-line"/g) ?? []).toHaveLength(1);
      return /id="b-job"[^>]*>.*?<\/textarea><p[^>]*data-testid="permission-line"[^>]*>([^<]*)/s.exec(
        html,
      )?.[1];
    };

    it("#6765: the job shows this bot's own permission before Next, also after Back", () => {
      expect(besideJob(draw(look))).toBe(free);
      expect(besideJob(draw({ ...look, permissions: "full" }))).toBe(free);
      expect(besideJob(draw({ ...look, permissions: "ask" }))).toBe(
        "Ada asks you before it changes anything or runs a command that changes something.",
      );
      expect(besideJob(draw({ ...look, chosen: null }, []))).toBe(free);
      expect(draw({ ...look, engine: false })).not.toContain('data-testid="permission-line"');
    });

    it("#6994: on OpenCode the job says that every command is asked about", () => {
      const list = [account("opencode:opencode", { title: "OpenCode", status: "ok" })];
      const more = { accounts: { models: [model("opencode", "OpenCode picks")] } };
      const asks = { ...look, chosen: "opencode:opencode", permissions: "ask" } as const;
      expect(besideJob(draw(asks, list, more))).toBe(
        "Ada asks you before it changes anything or runs a command.",
      );
    });

    it("#6765: the job names the computer and explains when an agent decides or needs an update", () => {
      const remote = draw(look, [CODEX], { connection: { computer: "Studio" } });
      expect(besideJob(remote)).toBe(free.replace("this Mac", "Studio"));
      const asks = { ...look, permissions: "ask" } as const;
      const decides = draw(asks, [CODEX], {
        engineAgents: [{ agent: "codex", canAskFirst: false } as EngineAgent],
      });
      expect(besideJob(decides)).toBe("Codex decides by itself when it asks.");
      const old = draw(
        { ...asks, chosen: "opencode:opencode" },
        [account("opencode:opencode", { title: "OpenCode", programNeeds: "asks" })],
        { accounts: { models: picksOf("opencode", "OpenCode picks") } },
      );
      expect(besideJob(old)).toBe("Update OpenCode on this Mac to use Ask before changes.");
    });
  });

  describe("with an OpenCode whose bots can't ask before changes on its computer yet", () => {
    const list = [
      CODEX,
      account("opencode:opencode", {
        ...{ title: "OpenCode", detail: "Through OpenCode on this PC.", status: "ok" },
        asksNotYet: true,
      }),
    ];
    const models = { accounts: { models: picksOf("opencode", "OpenCode picks") } };
    const FREE =
      "It can change or delete files and run commands on this Mac without checking with you.";
    const FIRST_FREE = "This bot can change or delete files and run commands without asking.";
    const FACT = "Asking before changes doesn&#x27;t work with OpenCode on Windows yet.";
    const choices = (html: string) =>
      [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)]
        .map(([tag]) => ({
          name: /aria-label="([^"]*)"/.exec(tag)?.[1],
          checked: tag.includes('aria-checked="true"'),
          off: / disabled=""/.test(tag),
        }))
        .filter(({ name }) => name === "Ask me first" || name === "Let it work without asking");

    it("#6564: New bot keeps Ask me first in sight and off, says why, and waits only for a person who chose to be asked", () => {
      const on = (permissions?: "ask" | "full") =>
        draw({ engine: true, chosen: "opencode:opencode", permissions }, list, models);
      const asks = on("ask");
      expect(asks).toContain(`${FACT} Choose another agent, or give Ada full access.`);
      // Nothing is chosen in its place.
      expect(choices(asks)).toEqual([
        { name: "Ask me first", checked: false, off: true },
        { name: "Let it work without asking", checked: false, off: false },
      ]);
      expect(asks).not.toContain(FREE);
      expect(create(asks)).toContain("disabled");
      expect(asks).not.toContain('data-testid="agent-update"');
      for (const permissions of [undefined, "full"] as const) {
        const full = on(permissions);
        expect(full).toContain(FACT);
        expect(full).toContain(FREE);
        expect(full).not.toContain("Choose another agent");
        expect(choices(full).map(({ checked }) => checked)).toEqual([false, true]);
        expect(create(full)).not.toContain("disabled");
      }
      // Another agent has both, as before.
      const other = draw({ engine: true, chosen: "codex:codex" }, list, models);
      expect(other).not.toContain(FACT);
      expect(choices(other)).toEqual([
        { name: "Ask me first", checked: false, off: false },
        { name: "Let it work without asking", checked: true, off: false },
      ]);
    });

    it("#6564: first setup has the same choice, there and on an agent that can ask", () => {
      const html = draw({ engine: true, first: true }, [list[1]!], models);
      expect(html).toContain(FACT);
      // Nothing to choose there, so it isn't offered.
      expect(html).toContain(
        ">This bot can change or delete files and run commands without asking.<",
      );
      expect(html.split("<footer")[1]).not.toContain("Ask me first");
      expect(choices(html).map(({ checked, off }) => [checked, off])).toEqual([
        [false, true],
        [true, false],
      ]);
      expect(create(html)).not.toContain("disabled");
      const other = draw({ engine: true, first: true });
      expect(other).toContain(FIRST_FREE);
      expect(choices(other)).toEqual([
        { name: "Ask me first", checked: false, off: false },
        { name: "Let it work without asking", checked: true, off: false },
      ]);
    });

    it("#6564: New bot names the computer the bot runs on, and none where that isn't known", () => {
      const at = (name: string, more: Partial<BotHome> = {}): BotHome => ({
        ...{ id: "h1", name, current: true, connected: true, gatewayId: READ.gatewayId },
        ...{ bots: [], tasksByBot: {}, ...more },
      });
      const UNKNOWN = "the computer this bot runs on";
      const unnamed = { computer: undefined } as unknown as Partial<ConnectionState>;
      const on = (
        computer: string | undefined,
        homes?: BotHome[],
        botHomeId = homes?.[0]?.id,
      ): string | undefined => {
        const html = draw({ engine: true, chosen: "codex:codex" }, [CODEX], {
          connection: computer === undefined ? unnamed : { computer },
          ...(homes && { botHomes: homes }),
          ...(botHomeId && { botHomeId }),
        });
        return /run commands on (.*?) without checking with you\./.exec(html)?.[1];
      };
      // No list of machines: the one the window is on, as its engine says it.
      expect(["this Mac", "this PC", "Studio"].map((each) => on(each))).toEqual([
        ...["this Mac", "this PC", "Studio"],
      ]);
      expect(on("this computer")).toBe(UNKNOWN);
      expect(on(undefined)).toBe(UNKNOWN);
      // The machine chosen, whatever the window says of its own.
      expect(on("this Mac", [at("Studio", { kind: "ssh" })])).toBe("Studio");
      expect(on(undefined, [at("Studio", { kind: "code" })])).toBe("Studio");
      expect(on("Studio", [at("This Mac, while Clawtrate is open", { kind: "here" })])).toBe(
        "this Mac",
      );
      expect(on("this computer", [at("this computer", { kind: "here" })])).toBe(UNKNOWN);
    });

    it("#6564: a choice to be asked first is still chosen when either screen opens again", () => {
      for (const first of [false, true]) {
        const html = draw({ engine: true, first, chosen: "codex:codex", permissions: "ask" });
        expect(choices(html).map(({ checked }) => checked)).toEqual([true, false]);
        expect(html).not.toContain(first ? "run commands without asking" : FREE);
        expect(create(html)).not.toContain("disabled");
      }
    });

    it("#6564: Ask me first, kept with nothing typed, is chosen again on both screens after a restart, on every agent, and Create waits where it can't ask", () => {
      const storage = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
        key: (at: number) => [...storage.keys()][at] ?? null,
        get length() {
          return storage.size;
        },
      });
      const agents = ["codex", "claude", "opencode", "kiro", "copilot"];
      const cases = [
        ...agents.map((agent) => ({ agent, windows: false })),
        { agent: "opencode", windows: true },
      ];
      for (const { agent, windows } of cases)
        for (const first of [false, true])
          for (const permissions of ["ask", "full"] as const) {
            const at = `${agent}-${windows}-${first}-${permissions}`;
            // Kept by one start for its engine, and read by the next, which never opened it.
            const id = `${at}-form`;
            saveForm("before", { id, name: first ? "Juniper" : "", permissions });
            const kept = storage.get(`clawtrate.draft.kept/engine:before|new-bot|${id}`);
            expect(kept !== undefined, at).toBe(permissions === "ask");
            if (kept)
              storage.set(
                `clawtrate.draft.kept/engine:${at}|new-bot|${id}-next`,
                kept.replace(id, `${id}-next`),
              );
            const again = first ? undefined : takeForm(at)?.permissions;
            const html = draw(
              { engine: true, first, chosen: first ? null : `${agent}:x`, permissions: again },
              [account(`${agent}:x`, { title: "Plan", ...(windows && { asksNotYet: true }) })],
              {
                accounts: { readOn: { ...READ, gatewayId: at }, models: picksOf(agent, "Picks") },
                connection: { gatewayId: at, computer: windows ? "this PC" : "this Mac" },
              },
            );
            const asks = permissions === "ask";
            if (first && windows && asks) {
              expect(
                radios(html).some((row) => row.checked),
                at,
              ).toBe(false);
              expect(html, at).toContain("Choose what this bot runs on.");
              expect(create(html), at).toContain("disabled");
              continue;
            }
            expect(choices(html), at).toEqual([
              { name: "Ask me first", checked: asks && !windows, off: windows },
              { name: "Let it work without asking", checked: !asks, off: false },
            ]);
            const free = first
              ? "This bot can change or delete files and run commands without asking."
              : "without checking with you";
            expect(html.includes(free), at).toBe(!asks);
            expect(html.includes(FACT), at).toBe(windows);
            expect(create(html)!.includes("disabled"), at).toBe(asks && windows);
          }
    });

    it("#6564: an agent that decides by itself when it asks says so in the choice's place on both screens", () => {
      const engineAgents = [{ agent: "codex", canAskFirst: false } as EngineAgent];
      for (const first of [false, true]) {
        const html = draw({ engine: true, first, chosen: "codex:codex" }, [CODEX], {
          engineAgents,
        });
        expect(html).toContain('data-testid="bot-decides-itself"');
        expect(choices(html)).toEqual([]);
        expect(html).not.toContain(first ? "run commands without asking" : FREE);
      }
    });
  });

  it("#6764 #7459: first setup describes the chosen permission once over Create", () => {
    const setup = { engine: true, first: true, chosen: "codex:codex" };
    const beside = (html: string) =>
      /id="b-job".*?<\/textarea>(.*?)role="radiogroup"/s.exec(html)?.[1];
    const line = "This bot can change or delete files and run commands without asking.";
    const full = draw(setup);
    expect(full).toContain('data-testid="model-plain">Codex picks');
    expect(full.split("<footer")[1]).toContain(line);
    expect(full.split("change or delete files")).toHaveLength(2);
    const asks = draw({ ...setup, permissions: "ask" });
    expect(asks.split("<footer")[1]).toContain(
      "This bot asks before it changes files or runs commands.",
    );
    expect(asks.split("asks before it changes files")).toHaveLength(2);
    expect(asks.split("<footer")[1]).not.toContain("Ask me first");
    expect(asks).not.toContain("run commands without asking");
    const own = draw(setup, [CODEX], {
      engineAgents: [{ agent: "codex", canAskFirst: false } as EngineAgent],
    });
    expect(beside(own)).toContain("Codex decides by itself when it asks.");
    expect(own).not.toContain("run commands without asking");
  });

  describe("with an OpenCode too old", () => {
    const old = (programNeeds: "runs" | "asks") =>
      account("opencode:opencode", {
        title: "OpenCode",
        detail: "Through OpenCode on this Mac.",
        status: "ok",
        programNeeds,
      });
    const models = { accounts: { models: picksOf("opencode", "OpenCode picks") } };
    const ASKS = "Update OpenCode on this Mac to use Ask before changes.";

    it("#5467: for any bot, it can't be chosen, and the line under Create says why", () => {
      const list = [CODEX, old("runs")];
      expect(radios(draw({ engine: true }, list, models))).toContainEqual({
        ...{ name: "OpenCode, Needs an update", checked: false, disabled: true },
      });
      const held = draw({ engine: true, chosen: "opencode:opencode" }, list, models);
      expect(createLine(held)).toBe(
        "OpenCode on this Mac needs an update, so it can't run this bot.",
      );
      expect(create(held)).toContain("disabled");
    });

    it("#5467: for one that asks, it can be chosen, and Create waits while the bot is to ask", () => {
      const on = (permissions?: "ask" | "full", list = [old("asks")]) =>
        draw({ engine: true, chosen: "opencode:opencode", permissions }, list, models);
      const asks = on("ask");
      expect(asks).toContain(ASKS);
      expect(create(asks)).toContain("disabled");
      for (const permissions of [undefined, "full"] as const) {
        const full = on(permissions);
        expect(full).not.toContain(ASKS);
        expect(create(full)).not.toContain("disabled");
      }
      const { programNeeds: _needs, ...current } = old("asks");
      expect(create(on("ask", [current]))).not.toContain("disabled");
      // First setup's bot is the same.
      const first = (permissions?: "ask") =>
        draw(
          { engine: true, first: true, chosen: "opencode:opencode", permissions },
          [old("asks")],
          models,
        );
      expect(first("ask")).not.toContain("This bot asks before");
      expect(first("ask").split(ASKS)).toHaveLength(2);
      expect(create(first("ask"))).toContain("disabled");
      expect(first()).not.toContain(ASKS);
      expect(first().split("<footer")[1]).not.toContain("Ask me first");
      expect(create(first())).not.toContain("disabled");
    });

    it("#5658: too old for any bot, it has Update under its row with nothing chosen, once for all its plans", () => {
      const named = { ...old("runs"), id: "opencode:work", label: "Work", title: "Work" };
      for (const first of [false, true]) {
        const html = draw({ engine: true, first }, [CODEX, old("runs"), named], {
          ...models,
          engineAgents: [oldRow("runs")],
        });
        expect(html.split('data-testid="agent-update"')).toHaveLength(2);
        const [before, after] = html.split('data-testid="agent-update"') as [string, string];
        expect(before.lastIndexOf('data-value="opencode:opencode"')).toBeGreaterThan(0);
        expect(before).not.toContain('data-value="opencode:work"');
        expect(after).toContain('data-value="opencode:work"');
      }
    });

    it("#5741: so has a Claude Code too old for any bot, and it says nothing of older chats", () => {
      const claude = { ...CLAUDE, status: "ok", programNeeds: "runs" as const };
      const named = { ...claude, id: "claude:work", label: "Work", title: "Work" };
      const row = { ...oldRow("runs"), agent: "claude" as const };
      const html = draw({ engine: true }, [CODEX, claude, named], { engineAgents: [row] });
      const [before, after, ...more] = html.split('data-testid="agent-update"') as string[];
      expect(more).toEqual([]);
      expect(before).toContain('data-value="claude:claude"');
      expect(after).toContain('data-value="claude:work"');
      expect(after).toContain(">Update<");
      expect(html).not.toContain("Any chats you had");
    });

    it("#5658: Update stands once under each of those lines, and only there", () => {
      const updates = (
        needs: "runs" | "asks",
        dialog: { first?: boolean; permissions?: "ask" | "full" } = {},
      ) => {
        const on = { engine: true, chosen: "opencode:opencode" };
        const more = { ...models, engineAgents: [oldRow(needs)] };
        const html = draw({ ...on, ...dialog }, [old(needs)], more);
        return html.split('data-testid="agent-update"').length - 1;
      };
      expect(updates("runs")).toBe(1);
      for (const first of [false, true]) {
        expect(updates("asks", { first, permissions: "ask" })).toBe(1);
        expect(updates("asks", { first })).toBe(0);
        expect(updates("asks", { first, permissions: "full" })).toBe(0);
      }
    });

    it("#5658: one that left nothing that starts has Try again and the person's command there", () => {
      for (const needs of ["runs", "asks"] as const) {
        const broke = { updateBroke: true as const, updateCommand: "a command" };
        const engineAgents = [{ ...oldRow(needs), ...broke }];
        const on = { engine: true, chosen: "opencode:opencode", permissions: "ask" as const };
        const html = draw(on, [old(needs)], { ...models, engineAgents });
        for (const each of [
          "now it doesn",
          "Try again",
          "Other ways",
          "After the update, press Check again.",
        ])
          expect(html).toContain(each);
      }
    });
  });

  it("F-034: reopens a draft kept on Connect an account at its Runs on step, the draft kept", () => {
    remember("new-bot", {
      draft: {
        name: "Ada",
        job: "Keeps my reading list.",
        picture: null,
        account: null,
        model: null,
        effort: null,
      },
      step: "connect",
    });
    const accounts = accountsOf([]);
    const connection = connectionOf(true);
    const state = { ...initialState, accounts, connection };
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state),
        children: createElement(NewBot, {
          state,
          info: { readOnly: false } as never,
          onClose: () => {},
          onCreated: () => {},
        }),
      }),
    ).replaceAll("&#x27;", "'");
    expect(html).toContain(">Runs on</h2>");
    expect(html).toContain("Choose the subscription Ada runs on.");
    expect(html).toContain(">No subscriptions yet</h4>");
    expect(html).toContain("To run Ada, set up an agent on this Mac.");
    expect(html).not.toContain("Connect an account");
  });

  it("shows each account's title and line, why one can't answer, and the model as words", () => {
    const html = draw({ engine: true, chosen: "codex:codex" });
    expect(radios(html)).toEqual([
      {
        name: "Codex",
        checked: true,
        disabled: false,
      },
      {
        name: "Claude Code, Not on this Mac",
        checked: false,
        disabled: true,
      },
      {
        name: "Codex\u00a0·\u00a0Work, Not signed in",
        checked: false,
        disabled: true,
      },
      // #6564: a new bot works without asking unless the person chooses to be asked.
      { name: "Ask me first", checked: false, disabled: false },
      { name: "Let it work without asking", checked: true, disabled: false },
    ]);
    expect(html).toContain('<p class="b-model-plain" data-testid="model-plain">Codex picks</p>');
    expect(html).not.toContain('data-testid="model-select"');
    expect(html).not.toContain('data-testid="effort-select"');
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
    expect(create(html)).not.toContain("disabled");
    expect(createLine(html)).toBeNull();
  });

  it("#6567: first setup and New bot name the model, and today's where the agent picks", () => {
    const models = [{ ...model("codex", "Codex picks"), today: "Loam" }];
    for (const first of [true, false]) {
      const html = draw({ engine: true, first, chosen: "codex:codex" }, [CODEX], {
        accounts: { models },
      });
      expect(html).toContain(
        '<p class="b-model-plain" data-testid="model-plain">Codex picks · Loam today</p>',
      );
    }
    const listed = [...models, { ...model("codex", "Loam"), id: "loam" }];
    const more = { accounts: { models: listed } };
    const picks = draw({ engine: true, chosen: "codex:codex" }, [CODEX], more);
    expect(picks).toContain('data-testid="model-today">Loam today</p>');
    const chosen = draw({ engine: true, chosen: "codex:codex" }, [CODEX], {
      ...more,
      model: "loam",
    });
    expect(chosen).not.toContain('data-testid="model-today"');
  });

  it("#4656: each row's second line is its plan, seen and heard, and none where its agent reported none", () => {
    const list = [
      { ...CODEX, plan: "plus" },
      CLAUDE,
      { ...WORK, status: "ok" as const, plan: "pro" },
    ];
    const html = draw({ engine: true, chosen: "codex:codex" }, list);
    expect(radios(html).map((each) => each.name)).toEqual([
      "Codex, ChatGPT Plus",
      "Codex\u00a0·\u00a0Work, ChatGPT Pro",
      "Claude Code, Not on this Mac",
      "Ask me first",
      "Let it work without asking",
    ]);
    expect([...html.matchAll(/class="b-choice-sub">([^<]*)</g)].map(([, line]) => line)).toEqual([
      "ChatGPT Plus",
      "ChatGPT Pro",
    ]);
  });

  it("keeps a choice that stopped answering, with Create off and the line that says why", () => {
    const signedOut = draw({ engine: true, chosen: "codex:w1" });
    expect(radios(signedOut).find((each) => each.checked)?.name).toMatch(
      /^Codex\u00a0·\u00a0Work,/,
    );
    expect(create(signedOut)).toContain("disabled");
    expect(createLine(signedOut)).toBe(
      "Codex\u00a0·\u00a0Work isn't signed in on this Mac, so it can't run this bot.",
    );
    const missing = draw({ engine: true, chosen: "claude:claude" });
    expect(create(missing)).toContain("disabled");
    expect(createLine(missing)).toBe("Claude Code isn't on this Mac, so it can't run this bot.");
  });

  it("F-472 #3706: Runs on asks once, on the plan that is signed in, with the rest under Other", () => {
    const html = draw({ engine: true });
    expect(html).toContain(">Runs on</h2>");
    expect(html).toContain("Choose the subscription Ada runs on.");
    expect(html).toContain('role="radiogroup" aria-label="Subscriptions"');
    expect(html).not.toContain(">Subscriptions</h4>");
    expect(radios(html).find((each) => each.checked)?.name).toMatch(/^Codex/);
    // The plans that can't answer, after the one that can.
    expect(html).toMatch(/codex:codex[\s\S]*<h4 class="b-group">Other<\/h4>[\s\S]*claude:claude/);
    expect(create(html)).not.toContain("disabled");
    expect(createLine(html)).toBeNull();
  });

  it("#3706: New bot starts on the plan the last bot used, and with none signed in chooses nothing", () => {
    const ready = { ...CLAUDE, status: "ok" };
    const binding = {
      botId: "otto",
      primary: null,
      provider: "claude",
      model: "default",
      account: "claude:claude",
      mode: "account" as const,
      fallbacks: null,
    };
    const last = draw({ engine: true }, [CODEX, ready], {
      accounts: { bindings: [binding] as never },
    });
    expect(radios(last).find((each) => each.checked)?.name).toMatch(/^Claude Code/);
    // The last bot's plan signed out: the one that is signed in instead.
    const out = draw({ engine: true }, [CODEX, CLAUDE], {
      accounts: { bindings: [binding] as never },
    });
    expect(radios(out).find((each) => each.checked)?.name).toMatch(/^Codex/);
    // None signed in: nothing chosen, as before.
    const none = draw({ engine: true }, [{ ...CODEX, status: "missing" }, CLAUDE]);
    expect(radios(none).some((each) => each.checked)).toBe(false);
    expect(create(none)).toContain("disabled");
  });

  it("says why no subscription can be chosen", () => {
    expect(createLine(draw({ engine: true }, [CLAUDE, WORK]))).toBe(
      "No agent is ready on this Mac yet.",
    );
  });

  it("says nothing of the gateway's when the accounts fail, admin is missing or the gateway is unnamed", () => {
    const lines = [
      "Couldn't load the gateway's accounts.",
      "Creating a bot changes the gateway's settings",
      "Reopen New bot to use this gateway",
      "Waiting for the gateway to say which gateway it is.",
    ];
    const cases = [
      { accounts: { status: "error" as const } },
      { connection: { canManage: false } },
      { connection: { gatewayId: null } },
    ];
    const said = (more: (typeof cases)[number]) =>
      draw({ engine: true }, undefined, more).replaceAll("&#x27;", "'");
    for (const more of cases) for (const line of lines) expect(said(more)).not.toContain(line);
  });

  it("says on the waiting line why a bot can't be made here: no manage, or reconnecting", () => {
    const said = (more: Parameters<typeof draw>[2]) =>
      wait(draw({ engine: true }, undefined, more));
    expect(said({ connection: { canManage: false } })).toBe(
      "This Mac can't make bots on this Mac. To change that, add it again there with a new setup code.",
    );
    expect(said({ connection: { gatewayId: null } })).toBe(
      "Reconnecting. This carries on by itself.",
    );
    expect(said({ connection: { status: "reconnecting", computer: "studio" } })).toBe(
      "Reconnecting to studio. This carries on by itself.",
    );
  });

  it("offers the models an agent lists, with their efforts, as a gateway's are", () => {
    vi.stubGlobal("innerHeight", 900);
    const listed = (id: string, name: string, levels: string[]) => ({
      ...model("codex", name),
      id,
      levels,
      defaultLevel: levels.at(-1) ?? null,
      supportsFast: levels.length > 0,
    });
    const html = draw({ engine: true, chosen: "codex:codex" }, undefined, {
      accounts: {
        models: [
          listed("default", "Codex picks", ["low", "high"]),
          listed("gpt-a", "GPT A", ["low", "high"]),
          listed("gpt-b", "GPT B", []),
          model("claude", "Claude Code picks"),
        ],
      },
    }).replaceAll("&#x27;", "'");
    expect(html).toContain('aria-label="Model: Codex picks" data-testid="model-select"');
    expect(html).toContain('aria-label="How hard it thinks: High" data-testid="effort-select"');
    expect(html).not.toContain('data-testid="model-plain"');
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);

    // #4240: an added subscription that lists its own offers those.
    const own = [listed("default", "Codex picks", ["low"]), listed("gpt-c", "GPT C", ["low"])];
    const onWork = draw(
      { engine: true, chosen: "codex:w1" },
      [CODEX, { ...WORK, status: "ok", models: own }],
      { accounts: { models: [model("codex", "Codex picks")] } },
    );
    expect(onWork).toContain('data-testid="model-select"');
    expect(onWork).toMatch(/aria-label="[^"]*: Low" data-testid="effort-select"/);
  });
});

describe("New bot's list of computers", () => {
  it("#5163: this computer has a capital there, and a name a person gave stays as it is", () => {
    const machine = (name: string, kind: "here" | "code", connected = true) => {
      const homes = [
        { id: kind, name, kind, connected, current: true, bots: [], tasksByBot: {} },
      ] as BotHome[];
      const html = draw({ engine: true }, undefined, { homes });
      return /aria-label="(Machine: [^"]*)"/.exec(html)?.[1];
    };
    expect(machine("this Mac", "here")).toBe("Machine: This Mac");
    expect(machine("this Mac", "here", false)).toBe("Machine: This Mac · Offline");
    expect(machine("this old Mac", "code")).toBe("Machine: this old Mac");
    expect(machine("this old Mac", "here")).toBe("Machine: this old Mac");
  });
});

describe("#3617: Add a bot on a device its owner hasn't marked yet", () => {
  const home = (id: string, name: string, more: Partial<BotHome> = {}): BotHome => ({
    id,
    name,
    kind: "code",
    current: false,
    connected: true,
    gatewayId: id,
    bots: [],
    tasksByBot: {},
    ...more,
  });
  const HERE = home("here", "this Mac", { kind: "here" });
  const STUDIO = home("studio", "studio", {
    current: true,
    gatewayId: "engine",
    cantMakeBots: true,
  });
  const WAITS = "This Mac can add bots on studio once it&#x27;s marked as yours.";
  const waiting: Partial<ConnectionState> = {
    hello: 1,
    scopes: [],
    canOperate: false,
    canManage: false,
    computer: "studio",
    otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
  };
  const drawn = (botHomes: BotHome[]) =>
    draw({ engine: true }, undefined, { connection: waiting, botHomes, botHomeId: "studio" });
  const machine = (html: string) => /<div class="b-field b-machine">.*?<\/button>/.exec(html)?.[0];

  it("#3617: the computer that waits is no place for the bot, and another one is asked for", () => {
    const html = drawn([HERE, STUDIO]);
    expect(machine(html)).toContain("Choose a machine");
    expect(html).not.toContain("studio");
    expect(html).toContain("You can’t create bots on this machine. Choose another.");
    expect(create(html)).toBeUndefined();
  });

  it("#3617: once it is marked it is a place again", () => {
    const { cantMakeBots: _none, ...marked } = STUDIO;
    expect(machine(drawn([HERE, marked]))).toContain("studio");
  });

  it("#3617: with no other computer it says why at once, with nothing to fill in", () => {
    for (const homes of [[STUDIO], [{ ...HERE, ended: true as const }, STUDIO]]) {
      const html = drawn(homes);
      expect(html).toContain(WAITS);
      expect(html).not.toMatch(/<input|<textarea|data-testid="create"/);
    }
  });
});

describe("first-bot setup on the engine", () => {
  it("lists every account, the one that can answer chosen, the others saying why", () => {
    const html = draw({ engine: true, first: true });
    expect(radios(html)).toEqual([
      {
        name: "Codex",
        checked: true,
        disabled: false,
      },
      {
        name: "Claude Code, Not on this Mac",
        checked: false,
        disabled: true,
      },
      {
        name: "Codex\u00a0·\u00a0Work, Not signed in",
        checked: false,
        disabled: true,
      },
      { name: "Ask me first", checked: false, disabled: false },
      { name: "Let it work without asking", checked: true, disabled: false },
    ]);
    expect(create(html)).not.toContain("disabled");
    expect(createLine(html)).toBeNull();
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
  });

  it("F-627: asks what the bot is for in New bot's field, which may be left empty", () => {
    const html = draw({ engine: true, first: true });
    expect(html).toContain('<label for="b-job">What is it for?</label>');
    const field = /<textarea([^>]*)>([^<]*)<\/textarea>/.exec(html);
    expect(field?.[1]).toContain('id="b-job"');
    expect(field?.[1]).toContain('class="input b-job"');
    expect(field?.[1]).toContain(
      'placeholder="For example: keeps my reading list and tells me what to read next"',
    );
    expect(field?.[2]).toBe("");
    expect(create(html)).not.toContain("disabled");
    // What was typed is kept with the name until a bot is made.
    remember(firstDraft(READ.gatewayId), {
      target: READ.target,
      url: "ws://127.0.0.1:1/ws",
      gatewayId: READ.gatewayId,
      name: "Juniper",
      job: "Plans my week.",
      account: null,
    });
    expect(draw({ engine: true, first: true })).toMatch(
      /<textarea[^>]*>Plans my week\.<\/textarea>/,
    );
  });

  it("keeps the person's choice when it stops answering: the other agent never takes its place", () => {
    const ready = { ...CLAUDE, status: "ok" };
    const both = draw({ engine: true, first: true, chosen: "claude:claude" }, [CODEX, ready]);
    expect(
      radios(both)
        .filter((each) => each.checked)
        .map((each) => each.name),
    ).toEqual(["Claude Code", "Let it work without asking"]);
    expect(create(both)).not.toContain("disabled");
    // Claude signs out: its row stays chosen, Create is off, and Codex is not chosen instead.
    const out = draw({ engine: true, first: true, chosen: "claude:claude" }, [
      CODEX,
      { ...CLAUDE, status: "missing" },
    ]);
    expect(
      radios(out)
        .filter((each) => each.checked)
        .map((each) => each.name),
    ).toEqual(["Claude Code, Not signed in"]);
    expect(create(out)).toContain("disabled");
    expect(createLine(out)).toBe(
      "Claude Code isn't signed in on this Mac, so it can't run this bot.",
    );
    // Back, the choice stands as it was.
    const back = draw({ engine: true, first: true, chosen: "claude:claude" }, [CODEX, ready]);
    expect(radios(back).find((each) => each.checked)?.name).toMatch(/^Claude Code/);
  });

  it("says nothing of the gateway's while the accounts load, fail or can't be used here", () => {
    const lines = [
      "Checking which models your gateway can use…",
      "Couldn’t load this gateway’s accounts and models.",
      "Reconnect to this gateway with full control to finish setting up.",
    ];
    const cases = [
      { accounts: { status: "loading" as const } },
      { accounts: { status: "error" as const } },
      { connection: { canManage: false } },
    ];
    for (const more of cases) {
      const html = draw({ engine: true, first: true }, undefined, more);
      for (const line of lines) expect(html).not.toContain(line);
    }
  });

  it("never shows an empty body: looking for the agents, no manage, or reconnecting", () => {
    const said = (more: Parameters<typeof draw>[2]) =>
      wait(draw({ engine: true, first: true }, undefined, more));
    expect(said({ accounts: { status: "loading" } })).toBe("Looking for your agents…");
    expect(said({ connection: { canManage: false, computer: "studio" } })).toBe(
      "This Mac can't make bots on studio. To change that, add it again there with a new setup code.",
    );
    expect(said({ connection: { status: "reconnecting" } })).toBe(
      "Reconnecting. This carries on by itself.",
    );
  });

  it("#3706: starts on the plan signed in, and asks the person to choose among several other programs", () => {
    const plan = draw({ engine: true, first: true }, [CODEX, { ...WORK, status: "ok" }]);
    expect(radios(plan).find((each) => each.checked)?.name).toMatch(/^Codex/);
    expect(create(plan)).not.toContain("disabled");
    const opencode = (id: string) =>
      account(id, { title: id, detail: "Through OpenCode on this Mac." });
    const html = draw(
      { engine: true, first: true },
      [opencode("opencode:a"), opencode("opencode:b")],
      { accounts: { models: [model("opencode", "OpenCode picks")] } },
    );
    expect(radios(html).some((each) => each.checked)).toBe(false);
    expect(create(html)).toContain("disabled");
    expect(createLine(html)).toBe("Choose what this bot runs on.");
  });

  it("with no account that can answer, shows why for each and offers nothing", () => {
    const html = draw({ engine: true, first: true }, [{ ...CODEX, status: "missing" }, CLAUDE]);
    expect(radios(html).map((each) => [each.name, each.disabled])).toEqual([
      ["Codex, Not signed in", true],
      ["Claude Code, Not on this Mac", true],
    ]);
    expect(create(html)).toContain("disabled");
    expect(createLine(html)).toBe("No agent is ready on this Mac yet.");
    // A keyboard reaches the first row, to read its state.
    expect(tabStops(html)).toBe(1);
    expect(html).not.toContain("No account is ready");
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
  });
});
