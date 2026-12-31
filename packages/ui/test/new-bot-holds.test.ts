// What holds a new bot before Create, and what doesn't: a job longer than is kept (#8490), no name or
// one another bot has (#8491), and never the look at an agent the bot doesn't run on (#8492). The real
// form over a real engine in this process, whose agents are scripted. Every name is made up.
import { ScriptedAgent, type AgentLook } from "@clawtrate/agents";
import { gatewayStamp, JOB_TOO_LONG } from "@clawtrate/core";
import { createElement } from "react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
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
beforeEach(() => {
  remember("new-bot", null);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("navigator", {});
});
afterAll(() => vi.unstubAllGlobals());

const CODEX = "codex:codex";
const CLAUDE = "claude:claude";
const LAST = "Never send an email yourself.";
const LONG = `${"Sort my mail into folders by who it is from. ".repeat(10)}${LAST}`;

/** An engine with Codex and Claude Code. `slow`: Codex's look ends only once `found` is called. */
async function world(slow = false) {
  const codex = Promise.withResolvers<void>();
  if (!slow) codex.resolve();
  const agentWith = (look: () => Promise<AgentLook>) =>
    Object.assign(new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Twelve."] }]] }), { look });
  const ready: AgentLook = {
    ...{ found: true, signedIn: true },
    models: [{ id: "one", name: "One", isDefault: true, efforts: [], fast: false }],
  };
  const agents = new Map([
    ["codex", agentWith(() => codex.promise.then(() => ready))],
    ["claude", agentWith(async () => ready)],
  ]);
  const on = await engine([], { agents });
  const me = await peer(on.address);
  await connected(me.client);
  const looked = me.client.call("agents.look", {});
  // The engine stops at the end of each test, with a look still open in some.
  looked.catch(() => {});
  const status = (id: string) =>
    me.client.state.accounts.accounts.find((each) => each.id === id)?.status;
  await until(me.client, () => status(CLAUDE) === "ok" && (slow || status(CODEX) === "ok"));
  const bridge = bridgeFor(me);
  const made = vi.fn();
  const focused: unknown[] = [];

  const open = async (first: boolean) => {
    const Screen = () =>
      createElement(NewBot, {
        ...{ state: useClawtrateState(), first, canSetUp: true, onClose: () => {} },
        onCreated: made,
      });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }), {
        createNodeMock: ({ props }: Instance) => ({
          ...{ focus: () => void focused.push(props.id ?? props.placeholder), style: {} },
          ...{ closest: () => null, querySelector: () => null, querySelectorAll: () => [] },
          ...{ showModal: () => {}, close: () => {}, hasAttribute: () => false, dataset: {} },
          ...{ addEventListener: () => {}, removeEventListener: () => {}, contains: () => false },
          getClientRects: () => [],
        }),
      });
    });
    const all = (is: (node: Instance) => boolean) => tree.root.findAll(is);
    const field = (at: "name" | "job") =>
      all(({ type, props }) =>
        at === "job"
          ? type === "textarea" && props.id === "b-job"
          : type === "input" && ["Name", "Juniper"].includes(props.placeholder as string),
      )[0]!;
    const radio = (id: string) =>
      all(({ type, props }) => type === "button" && props["data-value"] === id)[0];
    const press = (words: string | RegExp) =>
      act(async () => {
        const button = all(
          (node) => node.type === "button" && textOf(node).match(words)?.[0] === textOf(node),
        )[0]!;
        await (button.props.onClick as () => unknown)();
      });
    return {
      field,
      radio,
      press,
      type: (at: "name" | "job", value: string) =>
        act(async () =>
          (field(at).props.onChange as (event: object) => void)({ target: { value } }),
        ),
      choose: (id: string) => act(async () => (radio(id)!.props.onClick as () => void)()),
      tick: (id: string, on: boolean) =>
        act(async () =>
          (
            all(({ props }) => !!props.onTick && !!props.ticked)[0]!.props.onTick as (
              id: string,
              on: boolean,
            ) => void
          )(id, on),
        ),
      alerts: () => all(({ type, props }) => type === "p" && props.role === "alert").map(textOf),
      text: () => drawnText(tree.root),
      chosen: () => [CODEX, CLAUDE].filter((id) => radio(id)?.props["aria-checked"] === true),
      close: () => act(async () => tree.unmount()),
    };
  };
  return {
    ...{ me, open, made, focused },
    found: async () => {
      codex.resolve();
      await act(async () => {
        await looked;
        await until(me.client, () => status(CODEX) === "ok");
      });
    },
    before: async (name: string, account = CLAUDE) => {
      const { botId } = await me.apply({
        ...{ type: "createBot", name, avatar: null, account, provider: account.split(":")[0]! },
        ...{ model: "", effort: null, job: "Waters the beds." },
        stamp: gatewayStamp(me.client.state.connection)!,
      });
      await until(me.client, (state) =>
        state.accounts.bindings.some((each) => each.botId === botId),
      );
    },
    creates: () =>
      me.sockets
        .flatMap(({ sent }) => sent)
        .filter((frame) => frame.kind === "bot.create")
        .map((frame) => frame.payload as Record<string, unknown>),
  };
}

it("#8490: first setup keeps all of a long job, says how long one can be, and Create waits until it fits", async () => {
  const at = await world();
  const form = await at.open(true);
  await form.type("job", LONG);
  expect(form.field("job").props.maxLength).toBeUndefined();
  expect(form.field("job").props.value).toBe(LONG);
  expect(form.alerts()).toEqual([JOB_TOO_LONG]);
  expect(form.field("job").props["aria-describedby"]).toContain("b-job-error");
  await form.press("Create bot");
  expect(at.creates()).toEqual([]);
  expect(at.focused.at(-1)).toBe("b-job");
  await form.type("job", LAST);
  expect(form.alerts()).toEqual([]);
  await form.press("Create bot");
  await waitUntil(() => at.made.mock.calls.length > 0, "the bot made");
  expect(at.creates()).toMatchObject([{ job: LAST }]);
});

it("#8490: New bot stays on its first step with a job that is too long", async () => {
  const form = await (await world()).open(false);
  await form.type("name", "Fern");
  await form.type("job", LONG);
  await form.press("Next");
  expect(form.field("job").props.value).toBe(LONG);
  expect(form.alerts()).toEqual([JOB_TOO_LONG]);
  await form.type("job", LAST);
  await form.press("Next");
  expect(form.text()).toContain("Choose the subscription");
});

it("#8491: Next says that a bot needs a name, and that another bot has it, until the name is edited", async () => {
  const at = await world();
  await at.before("Fern");
  const form = await at.open(false);
  await form.type("job", LAST);
  expect(form.alerts()).toEqual([]);
  await form.press("Next");
  expect(form.alerts()).toEqual(["A bot needs a name."]);
  expect(at.focused.at(-1)).toBe("b-name");
  await form.type("name", "fern");
  expect(form.alerts()).toEqual([]);
  await form.press("Next");
  expect(form.alerts()).toEqual(["Another bot is already called Fern."]);
  await form.type("name", "Moss");
  expect(form.alerts()).toEqual([]);
  await form.press("Next");
  expect(form.text()).toContain("Choose the subscription");
  expect(at.creates()).toHaveLength(1);
});

it("#8491: first setup says before Create that a ticked starter bot has the first bot's name", async () => {
  const at = await world();
  const form = await at.open(true);
  await form.type("name", "scout");
  expect(form.alerts()).toEqual([]);
  await form.tick("scout", true);
  const words =
    "The starter bot you ticked is called scout too. Choose another name, or untick it.";
  expect(form.alerts()).toEqual([words]);
  await form.press("Create 2 bots");
  expect(at.creates()).toEqual([]);
  await form.tick("scout", false);
  expect(form.alerts()).toEqual([]);
  await form.press("Create bot");
  await waitUntil(() => at.made.mock.calls.length > 0, "the bot made");
  expect(at.creates()).toMatchObject([{ name: "scout" }]);
});

it("#8492: first setup opens on the agent that is ready, says the other is still being checked, and keeps what it shows once that ends", async () => {
  const at = await world(true);
  const form = await at.open(true);
  expect(form.text()).not.toContain("Looking for your agents");
  expect(form.chosen()).toEqual([CLAUDE]);
  expect(textOf(form.radio(CODEX)!)).toContain("Checking…");
  expect(form.radio(CODEX)!.props["aria-disabled"]).toBe(true);
  await form.choose(CODEX);
  expect(form.chosen()).toEqual([CLAUDE]);
  await at.found();
  expect(textOf(form.radio(CODEX)!)).not.toContain("Checking…");
  expect(form.chosen()).toEqual([CLAUDE]);
  // Now that it can answer, the person may still take it.
  await form.choose(CODEX);
  expect(form.chosen()).toEqual([CODEX]);
});

it("#8492: first setup makes its bot while another agent is still being checked", async () => {
  const at = await world(true);
  const form = await at.open(true);
  await form.press("Create bot");
  await waitUntil(() => at.made.mock.calls.length > 0, "the bot made");
  expect(at.creates()).toMatchObject([{ agent: "claude" }]);
  await at.found();
});

it("#8492: New bot takes a choice while the last bot's agent is still being checked, and keeps it", async () => {
  const at = await world(true);
  // Made on Codex by a client that doesn't wait for the look.
  await at.before("Fern", CODEX);
  const form = await at.open(false);
  await form.type("name", "Moss");
  await form.type("job", LAST);
  await form.press("Next");
  expect(form.chosen()).toEqual([]);
  expect(textOf(form.radio(CODEX)!)).toContain("Checking…");
  await form.choose(CLAUDE);
  await at.found();
  expect(form.chosen()).toEqual([CLAUDE]);
});
