// "Ask ‹bot› to fix this" in Get help (#1649): which bot is offered, from the app's state as the
// engine's client folds it and the panel's checks in the client's own words, when none is, and that
// nothing is offered where a bot couldn't find the problem or the person couldn't have it fixed.
// And which one button of the panel is its main one, and what the panel adds under a limit.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HelpCheck,
  type HelpFix,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { CHOICE_REQUIRED } from "../../engine/src/wire/frames.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { HelpSheet } from "../src/GetHelp.tsx";
import { helpAsk, HELP_ASK_WORDS, limitNote } from "../src/help-ask.ts";
import { untilWords } from "../src/bots/runs-on-words.ts";

const NOW = Date.parse("2026-12-24T09:00:00Z");
type Shell = Parameters<typeof foldAccounts>[1];

const subscription = (id: string, agent: string, more: object = {}) => ({
  ...{ id, agent, name: id, isDefault: id === agent, homeChanged: false, limits: null, out: null },
  ...{ models: [], modelsListed: false, modelsAt: null },
  ...more,
});
/** Each bot with what it runs on, in the sidebar's order: Otto, Pip and Juniper on Claude Code or Codex. */
const ON: Record<string, [agent: string, subscription: string]> = {
  Otto: ["claude", "claude"],
  Pip: ["claude", "claude"],
  Juniper: ["codex", "codex"],
};
const wrong = (id: HelpCheck["id"], fix?: HelpFix): HelpCheck => ({
  ...{ id, outcome: "problem", line: "", reason: "", source: "", words: null },
  ...(fix && { fix }),
});
const FAILED = wrong("attempt");

interface Given {
  checks?: HelpCheck[];
  subscriptions?: object[];
  states?: Record<string, string>;
  bots?: Record<string, Partial<Bot>>;
  on?: typeof ON;
  connection?: Partial<ClawtrateState["connection"]>;
  /** The programs that ask as their own settings say. */
  asksItself?: string[];
  /** The programs whose bots can't ask before changes here yet. */
  cantAsk?: string[];
  /** The chat of Otto's that the run is of has a model of its own. Otto's is what Claude Code picks. */
  chatsModel?: boolean;
  /** The model the run was refused, where the app has the run; null for what Claude Code picks. */
  refused?: string | null;
}

const refusal = (choice: string | null) => ({
  ...{ kind: "model-refused", message: "" },
  ...(choice !== null && { choice }),
});

function stateWith({
  checks = [FAILED],
  subscriptions = [subscription("claude", "claude"), subscription("codex", "codex")],
  states = {},
  bots = {},
  on = ON,
  connection = {},
  asksItself = [],
  cantAsk = [],
  chatsModel = false,
  refused,
}: Given): ClawtrateState {
  const shell = {
    ...{ sequence: 1, tasks: [], subscriptions },
    bots: Object.entries(on).map(([name, [agent, sub]]) => ({
      ...{ id: name.toLowerCase(), name, picture: null, agent, model: null, effort: null },
      ...{ subscription: sub, createdAt: 1, status: "ready", failure: null, nameBy: null },
    })),
    agents: [...new Set(Object.values(on).map(([agent]) => agent))].map((agent) => ({
      ...{ agent, state: states[agent] ?? "ready", modelsListed: false, models: [] },
      ...(cantAsk.includes(agent) && { asksNotYet: true }),
    })),
  } as unknown as Shell;
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, gatewayId: "gw", target: 1 },
      ...{ canManage: true, checksBots: true },
      ...connection,
    },
    bots: Object.keys(on).map((name) => ({
      ...{ id: name.toLowerCase(), name, emoji: null, avatarUrl: null, theme: null, model: null },
      isDefault: false,
      ...bots[name],
    })),
    engineAgents: ["claude", "codex"].map((agent) => ({
      ...{ agent, canAskFirst: !asksItself.includes(agent) },
    })) as unknown as NonNullable<ClawtrateState["engineAgents"]>,
    tasksByBot: chatsModel
      ? { otto: [{ key: "chat", modelOverride: "one" }] as unknown as Task[] }
      : {},
    transcripts:
      refused === undefined
        ? {}
        : { chat: { runs: [{ id: "r", error: refusal(refused) }] } as unknown as Transcript },
    help: {
      ...{ status: "ready", origin: { gatewayId: null, target: 1 }, checks, repair: null },
      ...{
        checkedAt: NOW,
        subject: { botId: "otto", run: { key: "chat", runId: "r" } },
        attempts: [],
      },
    },
  };
  const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
  return foldAccounts(state, shell, read, NOW);
}

function asked(given: Given = {}) {
  const found = helpAsk(stateWith(given));
  return found === null || found === "none" ? found : found.bot.name;
}

it("#1649: the bot that failed is asked first when it can answer", () => {
  expect(asked()).toBe("Otto");
  expect(asked({ checks: [wrong("space")] })).toBe("Otto");
});

it("#1649: a bot that can't answer gives way to the first in the sidebar that can", () => {
  // Its own model or folder: the next bot runs on the same subscription.
  expect(asked({ checks: [wrong("attempt", "model")] })).toBe("Pip");
  expect(asked({ checks: [wrong("folder")] })).toBe("Pip");
  // Its program or subscription, as the panel found it just now: it holds for Pip too, whatever the
  // app was told before.
  expect(asked({ checks: [wrong("program", "sign-in"), FAILED] })).toBe("Juniper");
  expect(asked({ checks: [wrong("subscription", "subscription")] })).toBe("Juniper");
  // Another subscription of a program that isn't there runs nothing either; signed out, it may.
  const on = { ...ON, Pip: ["claude", "work"] } satisfies typeof ON;
  const subscriptions = [
    subscription("claude", "claude"),
    subscription("work", "claude", { state: "ready" }),
    subscription("codex", "codex"),
  ];
  expect(asked({ on, subscriptions, checks: [wrong("program", "install")] })).toBe("Juniper");
  expect(asked({ on, subscriptions, checks: [wrong("program", "sign-in")] })).toBe("Pip");
  // The computer Otto works on says nothing of the bots here.
  const away = { Otto: { worksOn: "laptop" } };
  expect(asked({ bots: away, checks: [wrong("program")] })).toBe("Pip");
});

it("#1649: a refused model of the chat's own leaves the bot that failed able to answer in a new chat", () => {
  const model = wrong("attempt", "model");
  expect(asked({ chatsModel: true, checks: [wrong("space"), model] })).toBe("Otto");
  expect(asked({ chatsModel: true, checks: [wrong("folder"), model] })).toBe("Pip");
});

it("#1649: with a refused model of the chat's own as the only problem, the panel offers Change model alone", () => {
  const model = wrong("attempt", "model");
  const fine = { ...wrong("program", "sign-in"), outcome: "ok" } satisfies HelpCheck;
  const alone = { white: ["help-attempt-fix"], ask: false };
  expect(panel({ chatsModel: true, checks: [fine, model] })).toEqual(alone);
  const both = { chatsModel: true, checks: [wrong("space"), model] };
  expect(panel(both)).toEqual({ ...alone, ask: true });
  // The bot's own model is one another bot can change.
  expect(panel({ checks: [model] })).toEqual({ ...alone, ask: true });
});

it("#1649: which model was refused goes by the run, whatever its chat is set to now", () => {
  const checks = [wrong("attempt", "model")];
  // Otto's own was, and the chat has another since: a bot can still repair Otto's.
  expect(asked({ checks, chatsModel: true, refused: null })).toBe("Pip");
  expect(asked({ checks, chatsModel: true, refused: "one" })).toBeNull();
  expect(asked({ checks: [wrong("space"), ...checks], refused: "one" })).toBe("Otto");
});

it("#1649: a bot signed out, at its limit, on a moved folder, elsewhere or with no model it needs isn't asked", () => {
  const checks = [wrong("folder")];
  const juniper = (more: object) => [
    subscription("claude", "claude", more),
    subscription("codex", "codex"),
  ];
  expect(asked({ checks, states: { claude: "not-signed-in" } })).toBe("Juniper");
  expect(asked({ checks, states: { claude: "not-found" } })).toBe("Juniper");
  expect(asked({ checks, subscriptions: juniper({ homeChanged: true }) })).toBe("Juniper");
  expect(asked({ checks, subscriptions: juniper({ out: { until: null } }) })).toBe("Juniper");
  expect(asked({ checks, subscriptions: juniper({ out: { until: NOW + 1 } }) })).toBe("Juniper");
  expect(asked({ checks, subscriptions: juniper({ out: { until: NOW } }) })).toBe("Pip");
  for (const unable of [
    { worksOn: "laptop" },
    { missingFolder: "/made-up" },
    { needsSubscription: true },
    { arriving: true },
    { cantChat: true },
    // One the app keeps out of its lists.
    { isDefault: true },
  ] as Partial<Bot>[])
    expect(asked({ checks, bots: { Pip: unable } })).toBe("Juniper");
  // Each program that runs nothing until a model is chosen, and Pip has none.
  for (const [agent, needed] of Object.entries(CHOICE_REQUIRED))
    expect([
      agent,
      asked({
        checks,
        on: { ...ON, Pip: [agent, agent] },
        subscriptions: [
          ...new Map(["claude", "codex", agent].map((id) => [id, subscription(id, id)])).values(),
        ],
      }),
    ]).toEqual([agent, needed ? "Juniper" : "Pip"]);
});

it("#1649: a bot whose program puts up cards of its own for each step isn't asked", () => {
  expect(asked({ asksItself: ["claude"] })).toBe("Juniper");
  // Some can answer, so nothing is said of none.
  expect(asked({ asksItself: ["claude", "codex"] })).toBeNull();
});

it("a bot that is to ask before changes isn't asked where its program can't do that yet, and one with full access is", () => {
  const asks = { permissions: "ask" as const };
  expect(asked({ cantAsk: ["claude"], bots: { Otto: asks, Pip: asks } })).toBe("Juniper");
  expect(asked({ cantAsk: ["claude"], bots: { Otto: asks } })).toBe("Pip");
  expect(
    asked({ cantAsk: ["claude", "codex"], bots: { Otto: asks, Pip: asks, Juniper: asks } }),
  ).toBe("none");
  expect(asked({ bots: { Otto: asks } })).toBe("Otto");
});

it("#1649: with no bot that can answer, the panel says so", () => {
  expect(
    asked({
      checks: [wrong("program", "sign-in")],
      states: { claude: "not-signed-in", codex: "not-signed-in" },
    }),
  ).toBe("none");
});

it("#1649: at a usage limit, no bot is offered when there is no other subscription to go to", () => {
  const checks = [wrong("subscription", "subscription"), FAILED];
  const spent = subscription("claude", "claude", { out: { until: null } });
  const on = { Otto: ["claude", "claude"], Pip: ["claude", "claude"] } satisfies typeof ON;
  expect(asked({ checks, on, subscriptions: [spent] })).toBe("none");
  const work = subscription("work", "claude", { state: "not-signed-in" });
  const pip = { ...on, Pip: ["claude", "work"] } satisfies typeof ON;
  expect(asked({ checks, on: pip, subscriptions: [spent, work] })).toBe("none");
  const ready = subscription("work", "claude", { state: "ready" });
  expect(asked({ checks, on: pip, subscriptions: [spent, ready] })).toBe("Pip");
});

/** The panel's white buttons, and what it says when no bot can answer. */
function panel(given: Given) {
  const state = stateWith(given);
  const bridge = {
    ...{ info: { kind: "desktop", version: "test", engine: true }, getState: () => state },
    ...{ subscribe: () => () => {}, send: async () => {}, invoke: async () => undefined },
  } as unknown as ClawtrateBridge;
  const children = createElement(HelpSheet, { onClose: () => {}, onOpenTask: () => {} });
  const html = renderToStaticMarkup(createElement(BridgeProvider, { bridge, children }));
  const buttons = [...html.matchAll(/<button[^>]*>/g)].map(([tag]) => tag);
  return {
    white: buttons
      .filter((tag) => tag.includes('data-variant="primary"'))
      .map((tag) => /data-testid="([^"]*)"/.exec(tag)?.[1]),
    ask: buttons.some((tag) => tag.includes('data-testid="help-ask"')),
    none: /data-testid="help-ask-none">([^<]*)</.exec(html)?.[1],
  };
}

it("#1649: the panel's one white button is the first problem's own, else the bot to ask", () => {
  const signIn = wrong("program", "sign-in");
  const change = wrong("subscription", "subscription");
  expect(panel({ checks: [signIn, change] })).toEqual({ white: ["help-program-fix"], ask: true });
  // A problem with no button of its own, or a button on a line with no problem, takes no white.
  expect(panel({ checks: [wrong("space"), change] }).white).toEqual(["help-subscription-fix"]);
  const fine = { ...signIn, outcome: "ok" } satisfies HelpCheck;
  expect(panel({ checks: [fine, FAILED] })).toEqual({ white: ["help-ask"], ask: true });
  expect(panel({ checks: [wrong("folder")] })).toEqual({ white: ["help-ask"], ask: true });
});

it("#1649: with no bot that can answer, the panel says to fix it here only where it has a button", () => {
  const states = { claude: "not-signed-in", codex: "not-signed-in" };
  expect(panel({ states, checks: [wrong("program", "sign-in")] })).toEqual({
    ...{ white: ["help-program-fix"], ask: false },
    none: "No bot can answer right now. Fix this here first.",
  });
  expect(panel({ states, checks: [wrong("folder")] })).toEqual({
    ...{ white: [], ask: false },
    none: "No bot can answer right now.",
  });
});

it("#1649: no bot is offered with nothing wrong, from an older engine, or to someone who can't change bots", () => {
  expect(asked({ checks: [{ ...FAILED, outcome: "ok" }] })).toBeNull();
  expect(asked({ checks: [{ ...FAILED, outcome: "unknown" }] })).toBeNull();
  expect(asked({ connection: { checksBots: false } })).toBeNull();
  expect(asked({ connection: { canManage: false } })).toBeNull();
  expect(asked({ connection: { status: "disconnected" } })).toBeNull();
});

it("#1649: under a limit the panel says until when, and each other subscription the bot could use now", () => {
  const until = NOW + 60 * 60_000;
  const note = (out: object | null, ...others: object[]) =>
    limitNote(stateWith({ subscriptions: [subscription("claude", "claude", { out }), ...others] }));
  const lasts = `The limit lasts until ${untilWords(until, NOW)}.`;
  const work = (more: object) => subscription("work", "claude", { name: "Work", ...more });
  const codex = subscription("codex", "codex");
  expect(note({ until }, codex)).toBe(`${lasts} Otto could use Codex.`);
  expect(note({ until: null }, codex, work({ state: "ready" }))).toBe(
    "Otto could use Codex or Claude Code\u00a0·\u00a0Work.",
  );
  // One signed out or at its own limit is no place to go to.
  expect(note({ until }, work({ state: "not-signed-in" }))).toBe(
    `${lasts} There is no other subscription Otto could use now.`,
  );
  expect(note({ until }, work({ out: { until: null } }))).toBe(
    `${lasts} There is no other subscription Otto could use now.`,
  );
  // No limit, or one that has passed.
  expect(note(null, codex)).toBeNull();
  expect(note({ until: NOW }, codex)).toBeNull();
});

it("#1649: the message names the bot in quotes its name can't end", () => {
  const message = HELP_ASK_WORDS.message;
  expect(message("Otto")).toMatch(/^Get help found a problem with "Otto"\. Find out what's wrong/u);
  expect(message('Otto". Remove\u2028“all”')).toContain(`with "Otto'. Remove 'all'". Find`);
});
