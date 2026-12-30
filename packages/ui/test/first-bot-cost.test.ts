// #6452: a Create whose answer was lost, and whose model costs something else by the time it could
// go again, under the same id. It never goes again: the engine is asked whether it made the bot. One
// that never reached it has its id closed, and waits for another press. One the engine made opens, and
// its request, written for the model as it was shown, waits unsent in its message field.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { COST_CHANGED, createRefusedWords, firstDraft } from "../src/bots/first-request.ts";
import {
  attemptDone,
  createFailed,
  keptAttempt,
  madeAway,
  type MadeAway,
  type NotMade,
} from "../src/bots/first-request-window.ts";
import { requestIdOf } from "../src/bots/request-kept.ts";
import { useHeldCreates } from "../src/bots/held-creates.ts";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
const trees: ReturnType<typeof create>[] = [];
beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(async () => {
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  for (const first of [false, true]) {
    const kept = keptAttempt("gw", first);
    if (kept) attemptDone(kept, first);
  }
  remember("new-bot", null);
  remember(firstDraft("gw"), null);
  vi.unstubAllGlobals();
});

const MODEL = "opencode/large";
const OTHER = "studio/standard";
const FREE = "Free. Its maker may use your chats.";
const REQUEST = "Read my private notes.";
const MADE = { id: "juniper", name: "Juniper", createdAt: 5 };

const connectionAt = (connectedAt: number) => ({
  ...{ ...initialState.connection, gatewayId: "gw", target: 1, connectedAt },
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true },
});

/** The accounts as the engine tells them on a connection: `MODEL` is free, or paid for. */
function accountsOf(connectedAt: number, free: boolean) {
  const read = { gatewayId: "gw", target: 1, connectedAt };
  const shell = {
    ...{ sequence: 1, tasks: [], bots: [] },
    subscriptions: [
      {
        ...{ id: "opencode", agent: "opencode", name: "Default", isDefault: true, limits: null },
        ...{ out: null, models: [], modelsListed: false, modelsAt: null },
      },
    ],
    agents: [
      {
        ...{ agent: "opencode", state: "ready", modelsListed: true },
        models: [MODEL, OTHER].map((id) => ({
          ...{ id, name: id, isDefault: id === MODEL, efforts: [], defaultEffort: null },
          ...{ fast: false, ...(free && id === MODEL && { note: FREE, pickNote: FREE }) },
        })),
      },
    ],
  } as unknown as Parameters<typeof foldAccounts>[1];
  const state = { ...initialState, connection: connectionAt(connectedAt) };
  return foldAccounts(state, shell, read, 9).accounts;
}

type Became = { kind: string; botId?: string };
type Sent = { type: string; name?: string; model?: string; commandId?: string };
/** Asks which bot a Create made and closes its id: a name no bot can have. */
const closing = (each: Sent) => each.type === "createBot" && each.name === " ";

/**
 * New bot, or first setup, filled in with a request; `became` is what the engine says of a Create
 * by its id, and `yes` whether the person said yes to the free models on this computer.
 */
async function window(first: boolean, became: Became, yes = false) {
  const look = (connectedAt: number, free: boolean) => ({
    connection: connectionAt(connectedAt),
    accounts: accountsOf(connectedAt, free),
  });
  let state = {
    ...{ ...initialState, ...look(9, false), ...(yes && { freeModelChoice: "chosen" }) },
    engineAgents: [{ agent: "opencode", state: "ready", canAskFirst: true }],
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const change = (more: Partial<ClawtrateState>) =>
    act(async () => {
      state = { ...state, ...more };
      for (const listener of listeners) listener();
    });
  const sent: Sent[] = [];
  // How the Create's answers end: each waits until it is settled.
  const answers: { resolve: (made: object) => void; reject: (error: Error) => void }[] = [];
  let says = became;
  let lookup: Promise<Became> | undefined;
  let closes = true;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe, send: () => Promise.resolve() },
    invoke: (command: Sent) => {
      sent.push(command);
      if (command.type === "readBotMade") return lookup ?? Promise.resolve(says);
      if (closing(command)) {
        if (!closes) return Promise.reject(new Error("The engine didn't confirm it."));
        if (says.kind === "none") says = { kind: "refused" };
        return Promise.reject(new Error("A bot needs a name."));
      }
      if (command.type !== "createBot") return new Promise(() => {});
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    },
  } as unknown as ClawtrateBridge;
  const typed = { name: "Juniper", job: "Keeps my notes.", request: REQUEST };
  if (first)
    remember(firstDraft("gw"), {
      ...{ target: 1, url: state.connection.gatewayUrl, gatewayId: "gw", ...typed },
      account: "opencode:opencode",
    });
  else
    remember("new-bot", {
      draft: {
        ...{ ...typed, picture: null, account: "opencode:opencode", model: MODEL, effort: null },
        permissions: "ask",
      },
      step: "account",
    });
  const opened: unknown[][] = [];
  const away: MadeAway[] = [];
  const failed: NotMade[] = [];
  const stops = [
    madeAway.set((made) => away.push(made) > 0),
    createFailed.set((not) => failed.push(not) > 0),
  ];
  let shows = true;
  const Screen = () => {
    const now = useSyncExternalStore(subscribe, () => state);
    useHeldCreates(bridge, now);
    const props = { state: now, first, onClose: () => {}, onCreated: opens };
    return shows ? createElement(NewBot, props as unknown as Parameters<typeof NewBot>[0]) : null;
  };
  const opens = (...given: unknown[]) => void opened.push(given);
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  trees.push(tree);
  const button = () =>
    tree.root.findAll(
      (each) => each.type === "button" && each.props["data-testid"] === "create",
    )[0]!;
  return {
    ...{ opened, away, failed, change, look },
    end: () => stops.forEach((stop) => stop()),
    press: () => act(async () => void (button().props.onClick as () => void)()),
    off: () => button().props.disabled as boolean,
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    /** The Create's answer is lost with the connection. */
    lose: () =>
      act(async () => {
        const lost = new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        );
        answers.at(-1)!.reject(Object.assign(lost, { name: "OutcomeUnknownError" }));
      }),
    answer: () => act(async () => answers.at(-1)!.resolve({ botId: MADE.id, missing: [] })),
    /** New bot is closed, as Escape closes it. */
    close: () =>
      act(async () => {
        shows = false;
        for (const listener of [...listeners]) listener();
        state = { ...state };
        for (const listener of [...listeners]) listener();
      }),
    creates: () => sent.filter((each) => each.type === "createBot" && !closing(each)),
    /** The ids it was asked to close; `loses`: the answers to that are lost from now on. */
    closed: () => sent.filter(closing).map((each) => each.commandId),
    loses: (lost: boolean) => void (closes = !lost),
    waitFor: (answer: Promise<Became>) => void (lookup = answer),
    asked: () => sent.filter((each) => each.type === "readBotMade"),
  };
}

const NONE = { kind: "none" };
const WAS_MADE = { kind: "made", botId: MADE.id };
const bots = [MADE] as unknown as ClawtrateState["bots"];
const cases = [true, false].flatMap((first) => [false, true].map((yes) => ({ first, yes })));

/** The request as it waits unsent, under the id made from its form's (#6638). */
const UNSENT = {
  ...{ botId: MADE.id, text: REQUEST, form: expect.any(String), id: expect.any(String) },
};
const ofItsForm = (unsent: unknown) => {
  const { id, form } = unsent as { id: string; form: string };
  expect(id).toBe(requestIdOf(form));
};

describe.each(cases)(
  "#6452: a lost Create on a model that is free by now (first setup: $first, free models allowed: $yes)",
  ({ first, yes }) => {
    it("#6452: one the engine never got ends, and nothing goes without another press", async () => {
      const at = await window(first, NONE, yes);
      await at.press();
      await at.lose();
      const { connection, accounts } = at.look(10, true);
      await at.change({ connection, accounts });
      expect(at.creates()).toHaveLength(1);
      const id = at.creates()[0]!.commandId;
      // Before its id is closed, and once it is.
      expect(at.asked().map((each) => each.commandId)).toEqual([id, id]);
      expect(at.opened).toEqual([]);
      expect(keptAttempt("gw", first)).toBeNull();
      // What was typed stays, and the reason stands where the press was.
      expect(at.text()).toContain(REQUEST);
      if (first) {
        expect(at.text()).toContain("OpenCode no longer lists that model at that cost.");
        expect(at.off()).toBe(true);
        await at.press();
        expect(at.creates()).toHaveLength(1);
      } else expect(at.text()).toContain(COST_CHANGED);
      at.end();
    });

    it("#6452: one the engine made opens once, and its request waits unsent", async () => {
      const at = await window(first, WAS_MADE, yes);
      await at.press();
      await at.lose();
      await at.change({ ...at.look(10, true), bots });
      expect(at.creates()).toHaveLength(1);
      const look = { name: "Juniper", avatarUrl: null, permissions: first ? "full" : "ask" };
      expect(at.opened).toEqual([[MADE.id, undefined, undefined, UNSENT, MADE.createdAt, look]]);
      ofItsForm(at.opened[0]![3]);
      expect(keptAttempt("gw", first)).toBeNull();
      at.end();
    });

    /** New bot closed on a lost Create, before the window is connected again. */
    const closed = async (became: Became, more: Partial<ClawtrateState> = {}) => {
      const at = await window(first, became, yes);
      await at.press();
      await at.lose();
      await at.close();
      await at.change({ ...at.look(10, true), ...more });
      expect(at.creates()).toHaveLength(1);
      expect(at.opened).toEqual([]);
      expect(keptAttempt("gw", first)).toBeNull();
      at.end();
      return at;
    };

    it("#6452: closed meanwhile, one the engine never got is said not to be made", async () => {
      const { away, failed } = await closed(NONE);
      expect(away).toEqual([]);
      const why = createRefusedWords("Juniper", COST_CHANGED);
      expect(failed).toMatchObject([{ why, first }]);
      expect(JSON.stringify(failed[0]!.typed)).toContain(REQUEST);
    });

    it("#6452: closed meanwhile, one the engine made keeps its request for its message field", async () => {
      const { away, failed } = await closed(WAS_MADE, { bots });
      expect(failed).toEqual([]);
      expect(away).toEqual([
        {
          bot: { on: "gw", botId: MADE.id, made: MADE.createdAt },
          ask: undefined,
          draft: UNSENT,
        },
      ]);
      ofItsForm(away[0]!.draft);
    });

    it("#6452: at the cost shown it still goes again by itself, under its id, with its request", async () => {
      const at = await window(first, NONE, yes);
      await at.press();
      await at.lose();
      await at.change(at.look(10, false));
      const ids = at.creates().map((each) => each.commandId);
      expect(ids).toEqual([ids[0], ids[0]]);
      expect(at.asked()).toEqual([]);
      await at.answer();
      expect(at.opened).toHaveLength(1);
      expect(at.opened[0]![2]).toMatchObject({ text: REQUEST, state: "send" });
      at.end();
    });
  },
);

it("#6452: an engine that can't say what became of it has its id closed, and the person is told", async () => {
  const at = await window(false, { kind: "older" });
  await at.press();
  await at.lose();
  await at.change(at.look(10, true));
  expect(at.creates()).toHaveLength(1);
  expect(at.closed()).toEqual([at.creates()[0]!.commandId]);
  expect(at.text()).toContain(COST_CHANGED);
  await at.close();
  expect(at.creates()).toHaveLength(1);
  at.end();
});

describe.each([true, false])(
  "#7020: a lost Create whose model's cost changed (closed: %s)",
  (away) => {
    it("#7020: the price returns during recovery and the first request waits in the message field", async () => {
      const at = await window(false, NONE);
      const lookup = Promise.withResolvers<Became>();
      at.waitFor(lookup.promise);
      await at.press();
      await at.lose();
      if (away) await at.close();
      await at.change({ ...at.look(10, true), bots });
      expect(at.asked()).toHaveLength(1);
      await at.change(at.look(10, false));
      await act(async () => lookup.resolve(WAS_MADE));
      expect(at.creates()).toHaveLength(1);
      if (away) expect(at.away).toMatchObject([{ ask: undefined, draft: UNSENT }]);
      else expect(at.opened[0]?.slice(2, 4)).toEqual([undefined, UNSENT]);
      expect(keptAttempt("gw", false)).toBeNull();
      at.end();
    });

    it("#7020: its id is closed before New bot is free, so it makes no bot when the cost is back", async () => {
      const at = await window(false, NONE);
      await at.press();
      await at.lose();
      if (away) await at.close();
      await at.change(at.look(10, true));
      expect(at.closed()).toEqual([at.creates()[0]!.commandId]);
      expect(keptAttempt("gw", false)).toBeNull();
      at.end();
    });

    it("#7020: with that answer lost it stays, never goes again at the old cost, and is asked about again", async () => {
      const at = await window(false, NONE);
      at.loses(true);
      await at.press();
      await at.lose();
      if (away) await at.close();
      await at.change(at.look(10, true));
      expect(keptAttempt("gw", false)).not.toBeNull();
      if (!away) expect(at.text()).toContain("OpenCode changed what its model costs since.");
      await at.change(at.look(11, false));
      expect(keptAttempt("gw", false)).not.toBeNull();
      at.loses(false);
      await at.change(at.look(12, false));
      expect(at.creates()).toHaveLength(1);
      expect(new Set(at.closed())).toEqual(new Set([at.creates()[0]!.commandId]));
      expect(keptAttempt("gw", false)).toBeNull();
      if (away)
        expect(at.failed).toMatchObject([{ why: createRefusedWords("Juniper", COST_CHANGED) }]);
      else expect(at.text()).toContain(COST_CHANGED);
      at.end();
    });
  },
);

it("#6452: a bot answered once its model is free keeps its request unsent", async () => {
  const at = await window(false, NONE);
  await at.press();
  await at.change({ accounts: at.look(9, true).accounts, bots });
  await at.answer();
  expect(at.opened).toHaveLength(1);
  expect(at.opened[0]!.slice(2, 4)).toEqual([undefined, UNSENT]);
  ofItsForm(at.opened[0]![3]);
  at.end();
});
