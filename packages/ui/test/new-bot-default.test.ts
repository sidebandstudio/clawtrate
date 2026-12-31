// Add a bot starts on the subscription that Providers says new bots start on (#6729): the one checked
// in the form, the one the bot is made on and the one its first request runs on. The real form over a
// real engine in this process, whose agents are scripted. Every name is made up. First setup's
// example request is checked here too, in the same form.
import { realpathSync } from "node:fs";
import { ScriptedAgent, type AgentLook } from "@clawtrate/agents";
import {
  gatewayStamp,
  helloStamp,
  type AccountsState,
  type ClawtrateState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { FILL_EXAMPLE, FIRST_REQUEST_EXAMPLE, firstDraft } from "../src/bots/first-request.ts";
import { formIsBack } from "../src/bots/first-request-window.ts";
import { freeForm } from "../src/bots/bot-forms.ts";
import { JOB_IDEAS } from "../src/bots/job-ideas.ts";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { sendSetup } from "../src/bots/send-setup.ts";
import type { SetupAsk } from "../src/bots/setup-ask.ts";
import { engineCreateLine, engineState, startingPlan } from "../src/bots/words.ts";
import {
  act,
  bridgeFor,
  create,
  drawnText,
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
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllGlobals());

type Agent = "codex" | "claude";
const ASKED = "Count the seed trays.";
const OWN = "own";
const WORK = "Work";
const SIDE = "Side";

/**
 * An engine with Codex and Claude Code signed in, `agent` with Work and Side beside its own.
 * `signedOut`: the one whose own look finds it signed out, that agent's own included.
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
      return (
        status === (signedOut === OWN ? "missing" : "ok") && (name === OWN || ownSignIn === looked)
      );
    }),
  );
  const bindingOf = (botId: string) =>
    me.client.state.accounts.bindings.find((each) => each.botId === botId);
  const plain = bridgeFor(me);
  // One used up until then, in what the app is told: no scripted agent runs into its plan's limit.
  let used: { name: string; until: number; full: boolean } | undefined;
  const told = new WeakMap<ClawtrateState, ClawtrateState>();
  const bridge: typeof plain = {
    ...plain,
    getState: () => {
      const state = plain.getState();
      if (used === undefined) return state;
      const { name, until, full } = used;
      if (!told.has(state))
        told.set(state, {
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === id(name)
                ? { ...each, ...(full ? { fullUntil: until } : { out: { until } }) }
                : each,
            ),
          },
        });
      return told.get(state)!;
    },
  };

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
      field,
      value: (at: string) => field(at).props.value,
      next: () => press(() => button("Next")),
      choose: (name: string) => press(() => radio(id(name))),
      press: (words: string) => press(() => button(words)),
      back: () =>
        press(
          () =>
            all(({ props }) => props["aria-label"] === "Back to the picture" && !!props.onClick)[0],
        ),
      /** The one checked this moment. */
      shown: checked,
      row: (name: string) => radio(id(name))!,
      checkedIds: () =>
        accounts()
          .filter(({ id }) => radio(id)?.props["aria-checked"] === true)
          .map(({ id }) => id),
      off: () => button("Create")?.props.disabled ?? button("Create bot")?.props.disabled,
      checked: async () => {
        await waitUntil(() => checked() !== undefined, "a subscription checked");
        return checked();
      },
      close: () => act(async () => tree.unmount()),
      /** One of "Choose a job", by its title; "" for "Write my own". */
      job: (title: string) =>
        act(async () =>
          (
            all(({ props }) => props.label === "Choose a job" && !!props.onChoose)[0]!.props
              .onChoose as (title: string) => void
          )(title),
        ),
      tick: (id: string, on = true) =>
        act(async () =>
          (
            all(({ props }) => !!props.onTick && !!props.ticked)[0]!.props.onTick as (
              id: string,
              on: boolean,
            ) => void
          )(id, on),
        ),
      ticked: () => all(({ props }) => !!props.onTick && !!props.ticked)[0]?.props.ticked,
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
    /** `name` is used up for a minute from now, on a clock that `pass` moves. */
    useUp: (name: string, full = false) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });
      used = { name, until: Date.now() + 60_000, full };
    },
    pass: (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))),
    startOn: async (name: string) => {
      await me.apply({
        type: "setNewBotsStart",
        profileId: id(name),
        stamp: helloStamp(me.client.state.connection),
      });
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

it("#7182: Return accepts a suggestion before New bot moves on from the name or job", async () => {
  const { open } = await world("codex");
  const form = await open();
  await form.type("b-name", "松");
  await form.type("b-job", "予定を確認");
  for (const at of ["b-name", "b-job"]) {
    const press = form.field(at).props.onKeyDown as (event: object) => void;
    const preventDefault = vi.fn();
    for (const nativeEvent of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      await act(() =>
        press({ key: "Enter", nativeEvent, keyCode: nativeEvent.keyCode, preventDefault }),
      );
      expect(preventDefault).not.toHaveBeenCalled();
      expect(form.value("b-name")).toBe("松");
    }
  }
  await act(() =>
    (form.field("b-name").props.onKeyDown as (event: object) => void)({
      key: "Enter",
      nativeEvent: {},
      preventDefault() {},
    }),
  );
  expect(await form.checked()).toBeDefined();
  await form.close();
});

const fill = async (
  form: Awaited<ReturnType<Awaited<ReturnType<typeof world>>["open"]>>,
  name = "Moss",
) => {
  await form.type("b-name", name);
  await form.type("b-job", "Keeps the seed list.");
  await form.next();
};

const FORM = "|new-bot|";
const formsKept = () => [...storage].filter(([key]) => key.includes(FORM));
/** The app starts again: only what the storage has is there, under an id this start never had. */
const restart = (at: Awaited<ReturnType<typeof world>>) => {
  remember("new-bot", null);
  remember(firstDraft(at.me.client.state.connection.gatewayId), null);
  for (const [key, value] of formsKept()) {
    const id = key.slice(key.indexOf(FORM) + FORM.length);
    storage.delete(key);
    storage.set(`${key}x`, value.replaceAll(id, `${id}x`));
  }
};
const OWN_JOB = "Look up seed prices.";
const idea = JOB_IDEAS.find(({ title }) => title === "Research")!.job;

it.each([false, true])(
  "#7101: a job the person wrote is there after a restart, also with another one in the field (first setup: %s)",
  async (first) => {
    const at = await world("codex");
    const form = await at.open(first);
    await form.job("Research");
    expect(form.value("b-job")).toBe(idea);
    await form.type("b-job", OWN_JOB);
    await form.job("");
    expect(form.value("b-job")).toBe("");
    await form.close();
    restart(at);
    const again = await at.open(first);
    expect(again.value("b-job")).toBe("");
    await again.job("Research");
    expect(again.value("b-job")).toBe(OWN_JOB);
    await again.close();
  },
);

it("#7101: a subscription chosen by hand is chosen after a restart with nothing typed, in New bot and first setup", async () => {
  for (const first of [false, true]) {
    storage.clear();
    const at = await world("codex");
    await at.before();
    await at.startOn(WORK);
    const form = await at.open(first);
    if (!first) await fill(form);
    expect(await form.checked()).toBe(WORK);
    await form.choose(SIDE);
    if (!first) {
      await form.back();
      await form.type("b-name", "");
      await form.type("b-job", "");
    }
    await form.close();
    restart(at);
    const again = await at.open(first);
    if (!first) await fill(again);
    expect(await again.checked()).toBe(SIDE);
    await again.close();
  }
});

it.each([false, true])(
  "#7101: a saved subscription shows when it is used up after a restart until it resets (first setup: %s)",
  async (first) => {
    const at = await world("codex");
    await at.before();
    await at.startOn(WORK);
    const form = await at.open(first);
    if (!first) await fill(form);
    await form.choose(SIDE);
    if (!first) {
      await form.back();
      await form.type("b-name", "");
      await form.type("b-job", "");
    }
    await form.close();
    restart(at);
    at.useUp(SIDE);
    const again = await at.open(first);
    if (!first) await fill(again);
    expect(again.shown()).toBe(SIDE);
    expect(drawnText(again.row(SIDE))).toContain("Used up until");
    expect(again.row(SIDE).props["aria-label"]).toContain("Used up until");
    await at.pass(61_000);
    expect(again.shown()).toBe(SIDE);
    expect(drawnText(again.row(SIDE))).not.toContain("Used up");
    expect(again.row(SIDE).props["aria-label"]).not.toContain("Used up");
    await again.close();
  },
);

it("#7101: starters ticked in first setup are ticked after a restart, and none once they were taken off", async () => {
  const at = await world("codex");
  const form = await at.open(true);
  await form.checked();
  expect(form.ticked()).toEqual([]);
  await form.tick("sol");
  await form.close();
  restart(at);
  const again = await at.open(true);
  await again.checked();
  expect(again.ticked()).toEqual(["sol"]);
  await again.tick("sol", false);
  expect(formsKept()).toEqual([]);
  await again.close();
});

it("#7101: a form nobody touched keeps nothing, and starts on the new default after a restart", async () => {
  for (const first of [false, true]) {
    storage.clear();
    const at = await world("codex");
    await at.before();
    await at.startOn(WORK);
    const form = await at.open(first);
    if (first) expect(await form.checked()).toBe(WORK);
    // Only looked at.
    await form.job("Research");
    await form.job("");
    expect(formsKept()).toEqual([]);
    await form.close();
    restart(at);
    await at.startOn(SIDE);
    const again = await at.open(first);
    if (!first) await fill(again);
    expect(await again.checked()).toBe(SIDE);
    await again.close();
  }
});

it("#7101: a form that comes back late never takes the place of a choice made meanwhile, and waits for the next start", async () => {
  for (const what of ["subscription", "starter", "job", "nothing"] as const) {
    storage.clear();
    const at = await world("codex");
    const on = at.me.client.state.connection.gatewayId!;
    const late = { id: `late-${what}`, name: "Moss", job: "Keeps the seed list.", request: "" };
    const create = { id: "c1", provider: "codex", request: "" };
    const kept = { ...late, create, at: 1 };
    storage.set(
      `clawtrate.draft.kept/engine:${on}${FORM}${late.id}`,
      `${Date.now()} ${JSON.stringify(kept)}`,
    );
    const form = await at.open(true);
    await form.checked();
    if (what === "subscription") await form.choose(SIDE);
    if (what === "starter") await form.tick("sol");
    if (what === "job") {
      await form.job("Research");
      await form.type("b-job", OWN_JOB);
      await form.job("");
    }
    await act(async () => {
      freeForm(on, late.id);
      formIsBack();
    });
    const isBack = what === "nothing";
    expect(form.value("b-job"), what).toBe(isBack ? late.job : "");
    if (what === "subscription") expect(form.shown()).toBe(SIDE);
    if (what === "starter") expect(form.ticked()).toEqual(["sol"]);
    expect(
      formsKept().some(([key]) => key.endsWith(late.id)),
      what,
    ).toBe(true);
    await form.close();
  }
});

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

it("#6729: a form with only the name first setup suggests typed in it keeps its subscription", async () => {
  const at = await world("codex");
  await at.before();
  await at.startOn(WORK);
  const form = await at.open();
  await form.type("b-name", "Juniper");
  await form.close();
  await at.startOn(SIDE);
  const again = await at.open();
  expect(again.value("b-name")).toBe("Juniper");
  await again.type("b-job", "Keeps the seed list.");
  await again.next();
  expect(await again.checked()).toBe(WORK);
  await again.type("b-request", ASKED);
  expect(await again.createAndAsk()).toMatchObject({ account: at.id(WORK), ranOn: WORK });
  // The next one is a new form, on the default as it is now.
  const next = await at.open();
  await fill(next);
  expect(await next.checked()).toBe(SIDE);
});

it("#6729: first setup with something typed shows the same subscription when it is opened again", async () => {
  const at = await world("codex");
  await at.startOn(WORK);
  const form = await at.open(true);
  expect(await form.checked()).toBe(WORK);
  await form.type("b-job", "Keeps the seed list.");
  await form.close();
  await at.startOn(SIDE);
  const again = await at.open(true);
  expect(again.value("b-job")).toBe("Keeps the seed list.");
  expect(await again.checked()).toBe(WORK);
  await again.type("b-request", ASKED);
  expect(await again.createAndAsk()).toMatchObject({ account: at.id(WORK), ranOn: WORK });
});

it("#6729: a subscription chosen by hand stays chosen in a form whose words were cleared", async () => {
  const at = await world("codex");
  await at.before();
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  await form.choose(OWN);
  await form.back();
  await form.type("b-name", "");
  await form.type("b-job", "");
  await form.close();
  await at.startOn(SIDE);
  const again = await at.open();
  await fill(again);
  expect(await again.checked()).toBe(OWN);
});

it.each([
  ["codex", false],
  ["claude", false],
  ["codex", true],
  ["claude", true],
] as const)(
  "#6729: with the %s sign-in of its own signed out, the default subscription that is signed in is checked and makes the bot (first setup: %s)",
  async (agent, first) => {
    const at = await world(agent, OWN);
    await at.startOn(WORK);
    const form = await at.open(first);
    if (first) await form.type("b-job", "Keeps the seed list.");
    else await fill(form);
    expect(await form.checked()).toBe(WORK);
    expect(form.off()).toBe(false);
    await form.type("b-request", ASKED);
    expect(await form.createAndAsk()).toMatchObject({ account: at.id(WORK), ranOn: WORK });
    // With a bot there, the next one starts on it too, and another can be chosen for it by hand.
    const next = await at.open();
    await fill(next, "Fir");
    expect(await next.checked()).toBe(WORK);
    await next.choose(SIDE);
    expect(next.shown()).toBe(SIDE);
    expect(next.off()).toBe(false);
    await next.choose(OWN);
    expect(next.shown()).toBe(SIDE);
  },
);

for (const first of [false, true]) {
  const where = first ? "first setup" : "Add a bot";
  /** The form open, its default used up for a minute yet. */
  const opened = async () => {
    const at = await world("codex");
    if (!first) await at.before();
    await at.startOn(WORK);
    at.useUp(WORK);
    return { at, form: await at.open(first) };
  };
  const words = (form: Awaited<ReturnType<typeof opened>>["form"]) =>
    first ? form.type("b-job", "Keeps the seed list.") : fill(form);

  it(`#6729: ${where} left open with nothing typed starts on the default once its limit resets`, async () => {
    const { at, form } = await opened();
    if (first) expect(form.shown()).toBe(OWN);
    await at.pass(61_000);
    await words(form);
    expect(form.shown()).toBe(WORK);
    vi.useRealTimers();
    await form.type("b-request", ASKED);
    expect(await form.createAndAsk()).toMatchObject({ account: at.id(WORK), ranOn: WORK });
  });

  it(`#6729: ${where} keeps the subscription it showed once something is typed, also after the default's limit resets`, async () => {
    const { at, form } = await opened();
    await words(form);
    expect(form.shown()).toBe(OWN);
    await at.pass(61_000);
    expect(form.shown()).toBe(OWN);
    vi.useRealTimers();
    await form.type("b-request", ASKED);
    expect(await form.createAndAsk()).toMatchObject({ account: at.id(OWN), ranOn: OWN });
  });

  it(`#6729: ${where} keeps a subscription chosen by hand when the default's limit resets`, async () => {
    const { at, form } = await opened();
    if (!first) await fill(form);
    await form.choose(SIDE);
    await at.pass(61_000);
    expect(form.shown()).toBe(SIDE);
  });
}

it("#7386: first setup left blank returns to the preferred plan when its last full limit resets", async () => {
  const at = await world("codex");
  await at.startOn(WORK);
  at.useUp(WORK, true);
  const form = await at.open(true);
  expect(form.shown()).toBe(OWN);
  await at.pass(61_000);
  expect(form.shown()).toBe(WORK);
});

it("#6729: first setup starts on it too", async () => {
  const at = await world("codex");
  await at.startOn(WORK);
  const form = await at.open(true);
  expect(await form.checked()).toBe(WORK);
});

it("#7419: the example first setup fills in asks a bot without a job for examples, and one with a job about that job", async () => {
  const form = await (await world("codex")).open(true);
  const filled = async (job: string) => {
    await form.type("b-job", job);
    await form.type("b-request", "");
    await form.press(FILL_EXAMPLE);
    return form.value("b-request");
  };
  const none = "Give me three examples of what you can do for me here. Keep it short.";
  expect(await filled("")).toBe(none);
  expect(await filled(" \n")).toBe(none);
  expect(await filled("Keeps the seed list.")).toBe(FIRST_REQUEST_EXAMPLE);
});

it("#6729: the default of an agent the last bot isn't on doesn't move Add a bot to that agent", async () => {
  const at = await world("claude");
  const last = await bot(at.me);
  await until(at.me.client, () => at.bindingOf(last)?.account === "codex:codex");
  await at.startOn(WORK);
  const form = await at.open();
  await fill(form);
  expect(form.checkedIds()).toEqual(["codex:codex"]);
});

it("#6729: with its agent's own signed out, only a subscription whose own look found it signed in can be chosen", () => {
  const said = (ownSignIn?: string) => {
    const row = { id: "codex:work", provider: "codex", status: "missing", ownSignIn };
    const account = row as unknown as GatewayAccount;
    return [engineState(account, "this Mac"), engineCreateLine(account, true, "this Mac")];
  };
  expect(said("ready")).toEqual([null, null]);
  // Under Create, only what was found of that subscription itself (#6485).
  const signedOut = "Codex isn't signed in on this Mac, so it can't run this bot.";
  for (const [own, line] of [
    [undefined, signedOut],
    ["unchecked", "Codex hasn't been checked yet, so it can't run this bot."],
    ["not-signed-in", signedOut],
    ["not-found", "Codex isn't on this Mac, so it can't run this bot."],
  ] as const)
    expect(said(own), own).toEqual(["Not signed in", line]);
});

it("#7386: New bot passes over a full plan until its reset, even when marked or last used", () => {
  const pick = (fullUntil: number, workFull?: number) =>
    startingPlan(
      {
        accounts: [
          { id: "codex:codex", provider: "codex", status: "ok", startsHere: true, fullUntil },
          {
            id: "codex:work",
            provider: "codex",
            status: "ok",
            ownSignIn: "ready",
            fullUntil: workFull,
          },
          { id: "claude:claude", provider: "claude", status: "ok" },
        ],
        bindings: [{ botId: "fern", account: "codex:codex" }],
      } as unknown as AccountsState,
      "this Mac",
      1000,
    );
  expect(pick(1001)).toBe("codex:work");
  expect(pick(1001, 1001)).toBe("claude:claude");
  expect(pick(1000)).toBe("codex:codex");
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

it("#7464: New bot starts on a plan that was named before one that wasn't, and on that one when it is alone", () => {
  const claude = { id: "claude:claude", provider: "claude", status: "ok", namesNoPaidPlan: true };
  const codex = { id: "codex:codex", provider: "codex", status: "ok" };
  const pick = (accounts: object[]) =>
    startingPlan({ accounts, bindings: [] } as unknown as AccountsState, "this Mac", 1_000);
  expect(pick([claude, codex])).toBe("codex:codex");
  expect(pick([claude])).toBe("claude:claude");
});

it.each(["", "Keeps the seed list."])(
  "#7994: New bot keeps a typed Juniper after a restart with job '%s'",
  async (job) => {
    const at = await world("codex");
    await at.before();
    const form = await at.open();
    await form.type("b-name", "Juniper");
    if (job) await form.type("b-job", job);
    await form.close();
    vi.resetModules();
    const { takeForm } = await import("../src/bots/bot-forms.ts");
    expect(takeForm(at.me.client.state.connection.gatewayId)).toMatchObject({
      name: "Juniper",
      job,
    });
  },
);

it("#7994: editing the job in first setup keeps a name typed in New bot through both restarts", async () => {
  const at = await world("codex");
  const form = await at.open();
  await form.type("b-name", "Juniper");
  await form.close();
  restart(at);

  // The last bot went away. First setup now opens the saved form.
  const first = await at.open(true);
  await first.type("b-job", OWN_JOB);
  await first.close();
  restart(at);

  // A bot is here again, so the name field starts without a suggestion.
  const back = await at.open();
  expect(back.value("b-job")).toBe(OWN_JOB);
  expect(back.value("b-name")).toBe("Juniper");
  await back.close();
});
