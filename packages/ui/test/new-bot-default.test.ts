// Add a bot starts on the subscription that Providers says new bots start on (#6729): the one checked
// in the form, the one the bot is made on and the one its first request runs on. The real form over a
// real engine in this process, whose agents are scripted. Every name is made up.
import { realpathSync } from "node:fs";
import { ScriptedAgent, type AgentLook } from "@clawtrate/agents";
import { gatewayStamp, type AccountsState } from "@clawtrate/core";
import { createElement } from "react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { sendSetup } from "../src/bots/send-setup.ts";
import type { SetupAsk } from "../src/bots/setup-ask.ts";
import { startingPlan } from "../src/bots/words.ts";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  remember("new-bot", null);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    key: (at: number) => [...storage.keys()][at] ?? null,
    get length() {
      return storage.size;
    },
  });
});
afterAll(() => vi.unstubAllGlobals());

type Agent = "codex" | "claude";
const ASKED = "Count the seed trays.";
const OWN = "own";
const WORK = "Work";
const SIDE = "Side";

/**
 * An engine with Codex and Claude Code signed in, `agent` with Work and Side beside its own.
 * `signedOut`: the one of those two whose own look finds it signed out.
 */
async function world(agent: Agent, signedOut?: string) {
  const homes = new Map<string | undefined, string>([[undefined, OWN]]);
  const look = async ({ home }: { home?: string }): Promise<AgentLook> => {
    const name = homes.get(home) ?? OWN;
    return {
      ...{ found: true, signedIn: name !== signedOut },
      // Each lists its own model, so one taken from another subscription shows.
      models: [{ id: `model-${name}`, name, isDefault: true, efforts: [], fast: false }],
    };
  };
  const scripted = () =>
    Object.assign(new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Twelve."] }]] }), { look });
  const agents = new Map([
    ["codex", scripted()],
    ["claude", scripted()],
  ]);
  const on = await engine([], { agents });
  const me = await peer(on.address);
  await connected(me.client);
  await me.client.call("agents.look", {});
  const ids = new Map([[OWN, `${agent}:${agent}`]]);
  for (const name of [WORK, SIDE]) {
    const home = realpathSync(tempDir("new-bot-default-"));
    homes.set(home, name);
    const { made } = await me.client.command("subscription.add", { agent, name, home });
    await me.client.call("agents.look", { subscription: made[0]! });
    ids.set(name, `${agent}:${made[0]}`);
  }
  const accounts = () => me.client.state.accounts.accounts;
  const id = (name: string) => ids.get(name)!;
  await until(me.client, () =>
    [...ids].every(([name, id]) => {
      const { status, ownSignIn } = accounts().find((each) => each.id === id) ?? {};
      const looked = name === signedOut ? "not-signed-in" : "ready";
      return status === "ok" && (name === OWN || ownSignIn === looked);
    }),
  );
  const bindingOf = (botId: string) =>
    me.client.state.accounts.bindings.find((each) => each.botId === botId);
  const bridge = bridgeFor(me);

  /** Opens Add a bot, or first setup. */
  const open = async (first = false) => {
    let made: { botId: string; ask: SetupAsk | undefined } | undefined;
    const Screen = () =>
      createElement(NewBot, {
        ...{ state: useClawtrateState(), first, canSetUp: true, onClose: () => {} },
        onCreated: (botId, _task, ask) => void (made = { botId, ask }),
      });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
    });
    const all = (is: (node: Instance) => boolean) => tree.root.findAll(is);
    const field = (at: string) =>
      all(({ type, props }) => (type === "input" || type === "textarea") && props.id === at)[0]!;
    const press = (find: () => Instance | undefined) =>
      act(async () => (find()!.props.onClick as () => void)());
    const radio = (value: string) =>
      all(({ type, props }) => type === "button" && props["data-value"] === value)[0];
    const button = (words: string) =>
      all((node) => node.type === "button" && textOf(node) === words)[0];
    const checked = () =>
      [...ids].find(([, value]) => radio(value)?.props["aria-checked"] === true)?.[0];
    return {
      type: (at: string, value: string) =>
        act(async () =>
          (field(at).props.onChange as (event: object) => void)({ target: { value } }),
        ),
      value: (at: string) => field(at).props.value,
      next: () => press(() => button("Next")),
      choose: (name: string) => press(() => radio(id(name))),
      press: (words: string) => press(() => button(words)),
      checked: async () => {
        await waitUntil(() => checked() !== undefined, "a subscription checked");
        return checked();
      },
      close: () => act(async () => tree.unmount()),
      /** Create and ask, and its first request sent as the app sends it; what the bot runs on. */
      async createAndAsk() {
        await press(() => button("Create and ask"));
        await waitUntil(() => made !== undefined, "the bot made");
        const { botId, ask } = made!;
        const main = await until(me.client, (state) =>
          state.tasksByBot[botId]?.find((task) => task.isMain),
        );
        await me.apply({ type: "openSession", key: main.key });
        const left = await sendSetup(
          ask!,
          main.key,
          gatewayStamp(me.client.state.connection),
          (command) => bridge.invoke(command),
          true,
        );
        expect(left).toBeNull();
        const program = agents.get(agent)!;
        await waitUntil(() => program.started.length > 0, "the first request's run");
        expect(program.started.filter(({ text }) => text.includes(ASKED))).toHaveLength(1);
        await until(me.client, () => bindingOf(botId));
        return {
          account: bindingOf(botId)!.account,
          model: bindingOf(botId)!.model,
          ranOn: homes.get(program.opened.at(-1)!.home),
        };
      },
    };
  };
  return {
    ...{ me, open, id, bindingOf },
    startOn: async (name: string) => {
      await me.apply({ type: "setNewBotsStart", profileId: id(name) });
      await until(
        me.client,
        () => accounts().find((each) => each.id === id(name))?.startsHere === true,
      );
    },
    /** A bot already there, made on the subscription `name`. */
    before: async (name = OWN) => {
      const { botId } = await me.apply({
        ...{ type: "createBot", name: "Fern", avatar: null, account: id(name), provider: agent },
        ...{ model: "", effort: null, job: "Waters the beds." },
        stamp: gatewayStamp(me.client.state.connection)!,
      });
      await until(me.client, () => bindingOf(botId));
      return botId;
    },
    creates: () =>
      me.sockets
        .flatMap(({ sent }) => sent)
        .filter((frame) => frame.kind === "bot.create")
        .map((frame) => frame.payload as Record<string, unknown>),
  };
}

const fill = async (form: Awaited<ReturnType<Awaited<ReturnType<typeof world>>["open"]>>) => {
  await form.type("b-name", "Moss");
  await form.type("b-job", "Keeps the seed list.");
  await form.next();
};

it.each([
  ["codex", WORK],
  ["codex", SIDE],
  ["claude", WORK],
] as const)(
  "#6729: Add a bot checks the %s subscription new bots start on, %s, makes the bot on it and runs its first request there",
  async (agent, marked) => {
    const at = await world(agent);
    const fern = await at.before();
    await at.startOn(marked);
    const form = await at.open();
    await fill(form);
    expect(await form.checked()).toBe(marked);
    await form.type("b-request", ASKED);
    expect(await form.createAndAsk()).toMatchObject({ account: at.id(marked), ranOn: marked });
    // Made once, on that program's own pick, as its press showed it.
    const [, made, ...more] = at.creates();
    expect(more).toEqual([]);
    expect(made).toMatchObject({
      reviewed: {
        ...{ agent, subscription: at.id(marked).slice(agent.length + 1) },
        ...{ model: null, permissions: "full" },
      },
    });
    // The bot that was there stays where it was.
    expect(at.bindingOf(fern)?.account).toBe(at.id(OWN));
  },
);

it("#6729: a subscription chosen by hand wins over the one new bots start on, also in a form that comes back", async () => {
  const at = await world("codex");
  await at.before();
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  await form.choose(OWN);
  await form.press("Ask me first");
  await form.type("b-request", ASKED);
  await form.close();

  await at.startOn(SIDE);
  const again = await at.open();
  expect(await again.checked()).toBe(OWN);
  expect(again.value("b-request")).toBe(ASKED);
  expect(await again.createAndAsk()).toMatchObject({ account: at.id(OWN), ranOn: OWN });
  expect(at.creates().at(-1)).toMatchObject({
    reviewed: { subscription: "codex", permissions: "ask" },
  });
});

it("#6729: a form with the person's words in it keeps the subscription it showed", async () => {
  const at = await world("codex");
  await at.before();
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  expect(await form.checked()).toBe(WORK);
  await form.close();
  await at.startOn(SIDE);
  const again = await at.open();
  expect(await again.checked()).toBe(WORK);
});

it("#6729: Add a bot closed with nothing typed starts on the new default once it is opened again", async () => {
  const at = await world("codex");
  await at.before();
  const form = await at.open();
  await form.close();
  await at.startOn(WORK);
  const again = await at.open();
  await fill(again);
  expect(await again.checked()).toBe(WORK);
});

it("#6729: with the one new bots start on signed out, Add a bot starts on one that can answer", async () => {
  const at = await world("codex", WORK);
  await at.before();
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  expect(await form.checked()).toBe(OWN);
});

it("#6729: with the last bot on it too, one signed out is still not where Add a bot starts", async () => {
  const at = await world("codex", WORK);
  await at.before(WORK);
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  expect(await form.checked()).toBe(OWN);
});

it("#6729: first setup starts on it too", async () => {
  const at = await world("codex");
  await at.startOn(WORK);
  const form = await at.open(true);
  expect(await form.checked()).toBe(WORK);
});

it("#6729: the default of an agent the last bot isn't on doesn't move Add a bot to that agent", async () => {
  const at = await world("claude");
  await bot(at.me);
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  await expect(form.checked()).rejects.toThrow("Timed out");
});

it("#6729: one that is used up, moved or never signed in is passed over, and one used up before is not", () => {
  const NOW = 1_000;
  const pick = (more: object) => {
    const row = { provider: "codex", status: "ok" };
    return startingPlan(
      {
        accounts: [
          { ...row, id: "codex:codex" },
          { ...row, id: "codex:work", startsHere: true, ownSignIn: "ready", ...more },
        ],
        bindings: [{ botId: "fern", account: "codex:codex" }],
      } as unknown as AccountsState,
      "this Mac",
      NOW,
    );
  };
  expect(pick({})).toBe("codex:work");
  expect(pick({ out: { until: NOW - 1 } })).toBe("codex:work");
  for (const more of [
    { out: { until: NOW + 1 } },
    { out: { until: null } },
    { homeChanged: true },
    { ownSignIn: "unchecked", neverSignedIn: true },
    { ownSignIn: "not-found" },
  ])
    expect(pick(more), JSON.stringify(more)).toBe("codex:codex");
});
