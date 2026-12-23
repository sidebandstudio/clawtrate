// What a bot another bot messaged waits on the person for, in the "Messaged" card of the chat that
// asked it (#4322): the real cards of Pip's chat, on a real engine with scripted agents.
import { basename } from "node:path";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { ScriptedAgent, type AgentAdapter } from "../../agents/src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { CardScope, CardSlot, TrailingCards } from "../src/cards/index.ts";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

type ScriptStep = Parameters<typeof engine>[0][number][number];

const command = (id: string, words: string) =>
  ({
    ...{ type: "ask", id, kind: "approval", prompt: words },
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "command", command: words, exact: true },
  }) as ScriptStep;
const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const ASK_JUNE: ScriptStep = {
  ...{ type: "tool", id: "a1", tool: "message_bot" },
  input: { bot: "June", message: "Read the listings" },
};

/** Pip's chat once June, asked there, waits on the person: a team's chat, or any task of Pip's. */
async function juneAsks(june: ScriptStep[][], team = false) {
  const scripts: Record<string, ScriptStep[][]> = {
    pip: [[ASK_JUNE, say("June is on it.")]],
    june,
  };
  // One script for each turn of a bot, in whichever of its tasks.
  const agent: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          turns.push(scripts[basename(input.cwd)]?.shift() ?? []);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const { address } = await engine([], { agents: new Map([["codex", agent]]) });
  const me = await peer(address);
  const pip = await bot(me, "Pip", undefined, "full");
  const juneId = await bot(me, "June");
  const at = stamp(me.client);
  let key: string;
  if (team) {
    const members = [pip, juneId].map((botId) => ({ botId, role: "" }));
    const settings = {
      name: "Homes",
      goal: "",
      example: "",
      leadBotId: pip,
      route: "lead" as const,
      members,
    };
    const { teamId } = await me.apply({ type: "createBotTeam", team: settings, stamp: at });
    key = (await me.apply({ type: "openBotTeamChat", teamId, stamp: at })).key;
  } else key = (await me.apply({ type: "newTask", botId: pip, label: null })).key;
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  const send = (to: string, text: string) =>
    me.apply({ type: "sendMessage", key: to, text, mode: "auto", attachmentIds: [] });
  await send(key, "Find a flat");
  const theirs = await until(
    me.client,
    (state) => state.tasksByBot[juneId]?.find((task) => task.waitingFor)?.key,
  );
  const tell = (text: string) => send(theirs, text);
  return { address, me, key, theirs, juneId, tell };
}

/** The cards of the chat at `key`, as the conversation places them. */
async function cardsOf(me: Peer, key: string) {
  const Here = () => {
    const transcript = useClawtrateState().transcripts[key]!;
    return createElement(CardScope, {
      taskKey: key,
      transcript,
      children: [
        ...transcript.items.map((item) =>
          createElement(CardSlot, { key: item.id, item, children: null }),
        ),
        createElement(TrailingCards, { key: "rest" }),
      ],
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(me),
        children: createElement(OpenTaskContext.Provider, { value: () => {} }, createElement(Here)),
      }),
    );
  });
  const card = () => tree.root.findAllByProps({ "data-testid": "messaged-card" })[0]!;
  const named = (type: string, prop: string) =>
    tree.root.findAll((node) => node.type === type && node.props[prop] !== undefined);
  return {
    state: () => card()?.props["data-state"],
    isOpen: () => card()?.props.open,
    asked: () => named("section", "aria-label").map((node) => node.props["aria-label"]),
    press: (decision: string) =>
      act(async () => {
        const button = named("button", "data-decision").find(
          (node) => node.props["data-decision"] === decision,
        )!;
        (button.props.onClick as () => void)();
      }),
    close: () => act(() => tree.unmount()),
  };
}

const ASKED = ["June wants to run a command. Needs approval."];

describe("what a bot a bot messaged waits on the person for, in the chat that asked it (#4322)", () => {
  for (const team of [true, false]) {
    it(`#4322: an approval is answered in ${team ? "a bot team's" : "any other"} chat, in that bot's own task, also once the app opens again`, async () => {
      const { address, me, key, theirs } = await juneAsks(
        [[command("w1", "sort a.csv"), command("w2", "sort b.csv"), say("Two flats.")]],
        team,
      );
      const card = await cardsOf(me, key);
      await waitUntil(() => card.asked().length > 0, "June's approval in the card");
      expect([card.state(), card.isOpen()]).toEqual(["recipient-waiting", true]);
      expect(card.asked()).toEqual(ASKED);
      await card.press("allow-once");
      await until(
        me.client,
        (state) => state.transcripts[theirs]?.approvals.filter((each) => each.status === "allowed").length === 1, // prettier-ignore
      );
      await card.close();

      const again = await peer(address);
      await again.apply({ type: "openSession", key });
      await until(again.client, (state) => state.transcripts[key]?.status === "ready");
      const reopened = await cardsOf(again, key);
      await waitUntil(() => reopened.asked().length > 0, "June's next approval in the card");
      expect(reopened.asked()).toEqual(ASKED);
      await reopened.press("allow-once");
      await waitUntil(() => reopened.state() === "replied", "June's answer");
      expect([reopened.asked(), reopened.isOpen()]).toEqual([[], false]);
      await reopened.close();
    });
  }

  it("#4322: one answered on another device closes in the card", async () => {
    const { address, me, key, theirs } = await juneAsks([[command("w1", "sort a.csv")]], true);
    const card = await cardsOf(me, key);
    await waitUntil(() => card.asked().length > 0, "June's approval in the card");
    const other = await peer(address);
    await other.apply({ type: "openSession", key: theirs });
    const { id: approvalId } = await until(
      other.client,
      (state) => state.transcripts[theirs]?.approvals[0],
    );
    await other.apply({
      ...{ type: "resolveApproval", key: theirs, approvalId },
      ...{ decision: "deny", expiresInDays: null },
    });
    await waitUntil(() => card.asked().length === 0, "the card without it");
    expect([card.state(), card.isOpen()]).toEqual(["sent", false]);
    await card.close();
  });

  it("#4322: what the person's own message in that bot's task leads to is not the card's", async () => {
    const { me, key, theirs, juneId, tell } = await juneAsks([
      [command("w1", "sort a.csv"), say("Two flats.")],
      [command("w2", "sort b.csv")],
    ]);
    const card = await cardsOf(me, key);
    await waitUntil(() => card.asked().length > 0, "June's approval in the card");
    await card.press("allow-once");
    await waitUntil(() => card.state() === "replied", "June's answer");
    await me.apply({ type: "openSession", key: theirs });
    await tell("And the ones by the park");
    await until(
      me.client,
      (state) => state.tasksByBot[juneId]?.find((task) => task.key === theirs)?.waitingFor,
    );
    expect([card.state(), card.isOpen(), card.asked()]).toEqual(["replied", false, []]);
    await card.close();
  });
});
