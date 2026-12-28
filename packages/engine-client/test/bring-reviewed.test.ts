// Bringing bots over on OpenCode while its default changes between the press and the engine's
// answer: the app's own press, over the bridge's own check, to a real engine with a scripted
// OpenCode, from made-up OpenClaw and Hermes homes. What each bot runs on is read from the record's
// file. Nothing is asked of any agent, and the homes stay as they were.
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type AgentModel } from "@clawtrate/agents";
import {
  parseBridgeCommand,
  type BridgeCommand,
  type ClawtrateBridge,
  type ImportBotPreview,
} from "@clawtrate/core";
import { createElement, useReducer } from "react";
import type * as Import from "../../import/src/index.ts";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome, treeHash } from "../../import/test/make-home.ts";
import { NOT_REVIEWED, REVIEW_AGAIN } from "@clawtrate/engine/wire";
import { setBringOverHandler } from "../../ui/src/import/door.ts";
import {
  agentChoices,
  ENGINE_CANT_REVIEW,
  noticeOf,
  runEnded,
  startRows,
  useBringOver,
  type BringOver,
} from "../../ui/src/import/run.ts";
import { BRING_WORDS } from "../../ui/src/import/words.ts";
import { engine, peer, until } from "./engine.ts";

// While `at` is set, the first chat read waits there: the first bot is made, the next one isn't.
const chat = vi.hoisted(() => ({ at: undefined as (() => Promise<void>) | undefined }));
vi.mock("../../import/src/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Import>();
  const waits = <T extends Import.OpenClawHome>(home: T): T => {
    for (const each of home.bots.flatMap((bot) => bot.chats)) {
      const { messages } = each;
      each.messages = async function* () {
        const now = chat.at;
        chat.at = undefined;
        await now?.();
        yield* messages();
      };
    }
    return home;
  };
  return {
    ...original,
    readOpenClawHome: (...args: Parameters<typeof original.readOpenClawHome>) =>
      waits(original.readOpenClawHome(...args)),
    readHermesHome: (...args: Parameters<typeof original.readHermesHome>) =>
      waits(original.readHermesHome(...args)),
  };
});

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

const model = (id: string, name: string, free: boolean, isDefault = false): AgentModel => ({
  id,
  name,
  isDefault,
  efforts: [],
  fast: false,
  free,
});
const PAID = model("studio/standard", "Studio Standard", false);
const DEMO = model("opencode/demo-free", "Demo Free", true);
const OTHER = model("opencode/other-free", "Other Free", true);
/** The models listed, the first of them the default. */
const list = (first: AgentModel, ...rest: AgentModel[]) => [{ ...first, isDefault: true }, ...rest];

const SOURCES = {
  openclaw: () => {
    const made = makeHome();
    return { ...made, from: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } } };
  },
  hermes: () => {
    const made = makeHermesHome();
    return { ...made, from: { home: made.root, env: { HERMES_HOME: made.dir } } };
  },
};
type Product = keyof typeof SOURCES;

/** An engine whose OpenCode lists `first`, and the app's hold on a bringing over. */
async function bringing(product: Product, first: AgentModel[], freeOn = true) {
  const made = SOURCES[product]();
  const before = treeHash(made.root);
  let models = first;
  const opened: string[] = [];
  const adapter = (kind: string): AgentAdapter => {
    const scripted = new ScriptedAgent({
      turns: [],
      capabilities: { modelPerSession: true, permissionModes: ["ask", "full-access"] },
    });
    return {
      kind,
      capabilities: () => scripted.capabilities(),
      look: async () => ({ found: true, signedIn: true, ...(kind === "opencode" && { models }) }),
      openSession: (input) => {
        opened.push(kind);
        return scripted.openSession(input);
      },
    };
  };
  const on = await engine([], {
    importFrom: made.from,
    agents: new Map(["claude", "opencode"].map((kind) => [kind, adapter(kind)])),
  });
  const me = await peer(on.address);
  await until(me.client, (state) => state.connection.status === "connected");
  if (freeOn) await me.client.command("settings.set", { freeModels: true });
  const defaultNow = () =>
    me.client.state.accounts.models.find((each) => each.id === "default" && each.today)?.today;
  const row = () => me.client.state.engineAgents?.find((each) => each.agent === "opencode");
  await until(me.client, () => row()?.state === "ready" && defaultNow() !== undefined);

  /** OpenCode's list becomes `next`, as a look finds it, and the app has it. */
  const turn = async (next: AgentModel[]) => {
    models = next;
    await me.client.call("agents.look", { fresh: true });
    await until(me.client, () => defaultNow() === next.find((each) => each.isDefault)!.name);
  };
  // What happens once the press has left the app and before the engine has it.
  let between: (() => Promise<void>) | undefined;
  const { commandOnce } = me.client;
  me.client.commandOnce = async (...args) => {
    const now = between;
    between = undefined;
    await now?.();
    return commandOnce.apply(me.client, args);
  };

  const sent: BridgeCommand[] = [];
  const bridge = {
    getState: () => me.client.state,
    subscribe: (listener: () => void) => me.client.store.subscribe(listener),
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return me.apply(parseBridgeCommand(command));
    },
  } as unknown as ClawtrateBridge;
  let over: BringOver | undefined;
  let draw = () => {};
  const Hold = () => {
    [, draw] = useReducer((n: number) => n + 1, 0);
    over = useBringOver(bridge, me.client.state.engineImport);
    return null;
  };
  let tree: { unmount(): void } | undefined;
  await act(() => {
    tree = create(createElement(Hold));
  });
  let asked = 0;
  const forget = setBringOverHandler(() => void (asked += 1));
  onTestFinished(async () => {
    forget();
    await act(() => tree!.unmount());
  });

  const home = (await me.apply({ type: "importHomes" }))[0]!.id;
  const { bots } = await me.apply({ type: "importPreview", home });
  expect(bots.length).toBeGreaterThan(1);
  /** What the sheet gives a bot that is put on `agent`, as it reads now. */
  const choice = (agent: string) => {
    const { state } = me.client;
    // As the sheet read before a yes withdrawn since: what is sent then is the engine's to refuse.
    const { freeModelChoice: _now, ...read } = state;
    const rows = startRows(state.engineAgents ?? [], {
      ...read,
      ...(freeOn && { freeModelChoice: "chosen" }),
    });
    return agentChoices(rows).find((each) => each.agent === agent)!;
  };
  /** Draws what comes until the bringing over has ended, or there is none. */
  const ended = async () => {
    const done = () => over!.run === null || runEnded(over!.run);
    for (const until = Date.now() + 10_000; !done();) {
      if (Date.now() > until) throw new Error("The bringing over didn't end.");
      await act(async () => {
        await new Promise((next) => setTimeout(next, 10));
        draw();
      });
    }
  };
  return {
    ...{ me, home, bots, turn, opened, choice, sent },
    over: () => over!,
    /** Presses "Bring over" with `agent` for each bot, `then` happening on the way. */
    press: async (
      then?: () => Promise<void>,
      agent: (bot: ImportBotPreview, at: number) => string = () => "opencode",
    ) => {
      between = then;
      const chosen = bots.map((bot, at) => ({ ...bot, ...choice(agent(bot, at)) }));
      await act(() => over!.start(home, product, chosen));
      await ended();
      expect(between).toBeUndefined();
    },
    retry: async () => {
      await act(() => over!.retry());
      await ended();
    },
    /** An `import.start` as another app words it, waited for; the engine's reason when refused. */
    start: async (agent: unknown) => {
      const sources = bots.map((bot) => bot.source);
      try {
        await me.client.command("import.start", { home, bots: sources, agent });
      } catch (error) {
        return (error as Error).message;
      }
      await until(me.client, (state) => state.engineImport === undefined);
      return "started";
    },
    starts: () => sent.filter((each) => each.type === "importStart").length,
    asked: () => asked,
    /** What the closed record's own file keeps: how many imports ran, each bot's agent and model. */
    stored: async () => {
      await on.close();
      const db = new DatabaseSync(join(on.home, "record.sqlite"), { readOnly: true });
      try {
        return {
          runs: Number(db.prepare("SELECT count(*) AS n FROM imports").get()?.n),
          bots: db
            .prepare("SELECT agent, model FROM bots WHERE status <> 'removed' ORDER BY rowid")
            .all()
            .map((each) => `${String(each.agent)} ${String(each.model)}`),
        };
      } finally {
        db.close();
      }
    },
    /** No agent was asked anything and the home is as it was. */
    untouched: () => {
      expect(opened).toEqual([]);
      expect(treeHash(made.root)).toEqual(before);
    },
  };
}

const DEMO_RUNS = "opencode opencode/demo-free";
const OTHER_RUNS = "opencode opencode/other-free";
/** What a start the engine refused says: nothing came over, and what changed. */
const CHANGED = { text: expect.stringMatching(/^No bots came over\. .*Look again/), partway: true };

describe.each(["openclaw", "hermes"] as const)(
  "a default that changes on the way, from %s",
  (from) => {
    it("#6462: another free model takes the default's place, and each bot is on the one the person saw", async () => {
      const at = await bringing(from, list(DEMO, OTHER, PAID));
      await at.press(() => at.turn(list(OTHER, DEMO, PAID)));
      expect(await at.stored()).toEqual({ runs: 1, bots: at.bots.map(() => DEMO_RUNS) });
      at.untouched();
    });

    it("#6462: the model seen is gone: nothing starts, Try again asks again, and a new choice is the one kept", async () => {
      const at = await bringing(from, list(DEMO, OTHER, PAID));
      await at.press(() => at.turn(list(OTHER, PAID)));
      expect(noticeOf(at.over().run)).toEqual(CHANGED);
      expect(at.me.client.state.bots).toEqual([]);
      await at.retry();
      expect([at.starts(), at.asked(), at.over().run]).toEqual([1, 1, null]);
      await at.press();
      expect(at.over().run?.result?.status).toBe("done");
      expect(await at.stored()).toEqual({ runs: 1, bots: at.bots.map(() => OTHER_RUNS) });
      at.untouched();
    });

    it("#6462: it changes once the first bot is made: the others don't come over on another model", async () => {
      const at = await bringing(from, list(DEMO, OTHER, PAID));
      chat.at = () => at.turn(list(OTHER, PAID));
      await at.press();
      expect(chat.at).toBeUndefined();
      const landed = at.over().run!.result!.bots.map((bot) => bot.botId !== null);
      expect(landed).toEqual(at.bots.map((_, n) => n === 0));
      const [first, second] = at.over().run!.result!.bots;
      expect(first!.refused).toBeUndefined();
      expect(second!.left).toMatchObject({ botsRefused: 1 });
      // Its own reason stays with it, and the notice offers to choose again, never that all is done.
      expect(second!.refused).toBe(`OpenCode no longer lists ${DEMO.id}. ${REVIEW_AGAIN}`);
      expect(noticeOf(at.over().run)).toEqual({
        text: BRING_WORDS.noticeRefused(1, at.bots.length),
        partway: true,
      });
      expect(await at.stored()).toEqual({ runs: 1, bots: [DEMO_RUNS] });
      at.untouched();
    });
  },
);

describe("what the person saw a bot start on, held to by the engine", () => {
  it.each([
    ["free is now paid", DEMO, list(OTHER, { ...DEMO, free: false })],
    ["paid is now free", PAID, list(OTHER, { ...PAID, free: true })],
    ["paid is now free, still the default,", PAID, list({ ...PAID, free: true }, OTHER)],
  ])("#6462: the same model that was %s brings nothing", async (_what, seen, now) => {
    const at = await bringing("openclaw", list(seen, OTHER));
    await at.press(() => at.turn(now));
    expect(noticeOf(at.over().run)).toEqual(CHANGED);
    await at.retry();
    expect([at.starts(), at.asked()]).toEqual([1, 1]);
    expect(await at.stored()).toEqual({ runs: 0, bots: [] });
    at.untouched();
  });

  it("#6462: a paid model stays when a free one takes its place, though free models are off", async () => {
    const at = await bringing("openclaw", list(PAID, DEMO), false);
    await at.press(() => at.turn(list(DEMO, PAID)));
    const paid = "opencode studio/standard";
    expect(await at.stored()).toEqual({ runs: 1, bots: at.bots.map(() => paid) });
  });

  it("#6462: with no yes to free models, a start on one is refused, exactly as shown or not", async () => {
    const at = await bringing("openclaw", list(DEMO, PAID), false);
    const each = (choice: unknown) =>
      at.start(Object.fromEntries(at.bots.map((bot) => [bot.source, choice])));
    const { state } = at.me.client;
    const { starts: seen } = startRows(state.engineAgents ?? [], state).find(
      (each) => each.agent === "opencode",
    )!;
    expect(seen).toMatchObject({ model: DEMO.id, note: expect.any(String) });
    expect(await each(seen)).toContain("needs the owner's yes first");
    expect(await each({ ...seen, note: undefined })).toContain(REVIEW_AGAIN);
    expect(at.me.client.state.freeModelChoice).toBeUndefined();
    expect(await at.stored()).toEqual({ runs: 0, bots: [] });
    at.untouched();
  });

  it("#6462: free models turned off on the way bring nothing, the model seen still there", async () => {
    const at = await bringing("openclaw", list(DEMO, PAID));
    await at.press(async () => {
      await at.me.client.command("settings.set", { resetFreeModels: true });
    });
    expect(at.over().run).toMatchObject({ starting: false, current: null });
    expect(await at.stored()).toEqual({ runs: 0, bots: [] });
  });

  it("#6462: in a batch across two agents, each bot is on its own, or none comes over", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    const mixed = (_: unknown, n: number) => (n === 0 ? "claude" : "opencode");
    await at.press(() => at.turn(list(OTHER)), mixed);
    expect(noticeOf(at.over().run)).toEqual(CHANGED);
    expect(at.me.client.state.bots).toEqual([]);
    await at.turn(list(DEMO, OTHER));
    await at.press(() => at.turn(list(OTHER, DEMO)), mixed);
    expect(await at.stored()).toEqual({ runs: 1, bots: ["claude null", DEMO_RUNS] });
    at.untouched();
  });

  it("#6462: a bot already here keeps its model and takes what is new, the one it was seen on gone", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    await at.press();
    await at.press(() => at.turn(list(OTHER)));
    expect(at.over().run?.result?.status).toBe("done");
    expect(await at.stored()).toEqual({ runs: 2, bots: at.bots.map(() => DEMO_RUNS) });
  });

  it("#6462: one here as it starts, and removed on the way, isn't made anew; the others go on", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    await at.press();
    const gone = at.me.client.state.bots.at(-1)!;
    chat.at = async () => {
      await at.me.client.command("bot.remove", { botId: gone.id });
      await until(at.me.client, (state) => !state.bots.some((each) => each.id === gone.id));
    };
    const byBot = Object.fromEntries(at.bots.map((bot) => [bot.source, "opencode"]));
    expect(await at.start(byBot)).toBe("started");
    expect(chat.at).toBeUndefined();
    expect(await at.stored()).toEqual({ runs: 2, bots: at.bots.slice(1).map(() => DEMO_RUNS) });
  });

  it("#6462: once the choice is reset, bots already here take what is new and a new one waits for it", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    const reset = () => at.me.client.command("settings.set", { resetFreeModels: true });
    // Only the first comes over, as OpenCode's list changes once it is made.
    chat.at = () => at.turn(list(OTHER));
    await at.press();
    await at.turn(list(DEMO, OTHER));
    await reset();
    await at.press();
    expect(at.over().run).toMatchObject({ starting: false, current: null });
    expect(at.me.client.state.bots).toHaveLength(1);
    await at.me.client.command("settings.set", { freeModels: true });
    await at.press();
    expect(at.me.client.state.bots).toHaveLength(at.bots.length);
    await reset();
    await at.press();
    expect(at.over().run?.result?.status).toBe("done");
    expect(await at.stored()).toEqual({ runs: 3, bots: at.bots.map(() => DEMO_RUNS) });
    at.untouched();
  });

  it("#6462: OpenCode's name alone brings no new bot, though free models are on, and is enough for one already here", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    const byBot = Object.fromEntries(at.bots.map((bot) => [bot.source, "opencode"]));
    for (const alone of ["opencode", byBot]) expect(await at.start(alone)).toContain(NOT_REVIEWED);
    expect(at.me.client.state.bots).toEqual([]);
    await at.press();
    await at.turn(list(OTHER, DEMO));
    for (const alone of ["opencode", byBot]) expect(await at.start(alone)).toBe("started");
    expect(await at.stored()).toEqual({ runs: 3, bots: at.bots.map(() => DEMO_RUNS) });
  });

  it("#6462: a start that says a model in another shape, or none where one is listed, is refused", async () => {
    const at = await bringing("openclaw", list(DEMO, OTHER));
    const each = (choice: unknown) =>
      at.start(Object.fromEntries(at.bots.map((bot) => [bot.source, choice])));
    for (const bad of [
      { agent: "claude", model: "opus" },
      { agent: "opencode" },
      { agent: "opencode", model: "" },
      { agent: "opencode", model: DEMO.id, note: 1 },
    ])
      expect(await each(bad)).toContain(ENGINE_CANT_REVIEW);
    const { note: _note, ...seen } = at.choice("opencode").starts!;
    for (const unseen of [null, DEMO.id])
      expect(await each({ ...seen, model: unseen })).toContain(REVIEW_AGAIN);
    expect(await at.stored()).toEqual({ runs: 0, bots: [] });
  });
});
