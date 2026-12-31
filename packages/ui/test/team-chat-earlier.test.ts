// A bot team's chat from before the team changed: who still gets what is written there, what the
// notice and the message box say of it, and the way to the current chat. A real engine whose
// scripted agents keep what each bot is given.
import { basename } from "node:path";
import { createElement } from "react";
import { expect, it } from "vitest";
import { turnText } from "../../agents/src/context.ts";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "../../agents/src/index.ts";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { openChat } from "@clawtrate/core";
import { fillTeamHistory } from "../../engine-client/test/team.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { TeamSwitched, teamReceives } from "../src/team-chat/TeamStart.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

type Route = "lead" | "open";
type Sent = { handTo?: string; turns?: number };
const REFERENCE = "The order is PX-4417.";
const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const ask = (name: string): ScriptStep => ({
  ...{ type: "tool", id: `to-${name}`, tool: "message_bot" },
  input: { bot: name, message: "Count the boxes", wait: true },
});

/** Lark's team with Moss and its chat, where the person gave an order's reference. */
async function world(route: Route) {
  const given: Record<string, string[]> = { lark: [], moss: [], reed: [] };
  const next: Record<string, ScriptStep[]> = {};
  let ended = 0;
  const agent: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const name = basename(input.cwd);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      session.subscribe((event) => void (event.type === "turn_ended" && (ended += 1)));
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          given[name]!.push(turnText(turn, []));
          turns.push(next[name] ?? [say("Counted.")]);
          delete next[name];
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const { address, pauseRuns } = await engine([], { agents: new Map([["codex", agent]]) });
  const me = await peer(address);
  const lark = await bot(me, "Lark", undefined, "full");
  const moss = await bot(me, "Moss", undefined, "full");
  const reed = await bot(me, "Reed", undefined, "full");
  const at = stamp(me.client);
  const team = (helper: string, route: Route, leadBotId = lark) => ({
    ...{ name: "Parcel", goal: "", example: "", leadBotId, route },
    members: [lark, helper].map((botId) => ({ botId, role: "" })),
  });
  const { teamId } = await me.apply({
    ...{ type: "createBotTeam", team: team(moss, route), stamp: at },
  });
  const openChat = async () => {
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    return key;
  };
  const task = (key: string) =>
    Object.values(me.client.state.tasksByBot)
      .flatMap((tasks) => tasks ?? [])
      .find((each) => each.key === key);
  /** Sends the person's words, and waits until the `turns` they start are over and shown so. */
  const send = async (key: string, text: string, { handTo, turns = 1 }: Sent = {}) => {
    const over = ended + turns;
    await me.apply({
      ...{ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] },
      ...(handTo !== undefined && { handTo }),
    });
    await until(me.client, () => ended >= over && task(key)?.teamChat?.atWork === false);
  };
  const earlier = await openChat();
  await send(earlier, REFERENCE);
  const change = async (to: ReturnType<typeof team>) => {
    const { revision } = me.client.state.botTeams![0]!;
    await me.apply({ type: "updateBotTeam", teamId, revision, team: to, stamp: at });
    await until(me.client, (state) => state.botTeams![0]!.revision > revision);
  };
  const opened: string[] = [];
  const notice = async (key: string) => {
    let tree!: Renderer;
    const shown = task(key)!;
    const lead = me.client.state.bots.find((each) => each.id === shown.botId)!;
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge: bridgeFor(me),
          children: createElement(OpenTaskContext.Provider, {
            value: (_: string, key: string) => void opened.push(key),
            children: createElement(TeamSwitched, { chat: shown.teamChat!, lead }),
          }),
        }),
      );
    });
    const all = (type: string) => tree.root.findAll((node) => node.type === type);
    return {
      words: ["h2", "p", "button"].map((type) => all(type).map(textOf).join()),
      press: () =>
        act(async () => {
          expect(all("button")[0]!.props.disabled).toBe(false);
          (all("button")[0]!.props.onClick as () => void)();
        }),
    };
  };
  const receives = (key: string) => {
    const { bots, botTeams } = me.client.state;
    return teamReceives(botTeams![0]!, task(key)!.teamChat!, bots);
  };
  return {
    ...{ me, given, next, lark, moss, reed, team, change, openChat, send, notice, receives },
    ...{ earlier, opened, task, pauseRuns },
  };
}

const HIDDEN = ["", "", ""];

it("#6676: after a swap the earlier chat says who is still in it, and its messages reach exactly them", async () => {
  const its = await world("open");
  const { given, earlier } = its;
  expect((await its.notice(earlier)).words).toEqual(HIDDEN);
  await its.send(earlier, "Check the order", { handTo: its.moss });
  expect(given.moss![0]).toContain("Check the order");
  expect(given.moss![0]).toContain(REFERENCE);
  expect(given.reed).toEqual([]);
  // The engine refers back to history it already gave Moss. Add a new detail before the swap.
  const detail = "Deliver to bay 19.";
  await its.send(earlier, detail);
  await its.change(its.team(its.reed, "open"));

  const notice = await its.notice(earlier);
  expect(notice.words).toEqual([
    "The team changed.",
    "This chat still has Lark and Moss. The team now has Lark and Reed. The current chat starts empty.",
    "Open current chat",
  ]);
  expect(its.receives(earlier)).toBe(
    "Messages here go to Lark, or the bot you name with @. Moss may still see them.",
  );
  // It is as it says: the lead's request reaches Moss with the chat so far, and Reed gets nothing.
  its.next.lark = [ask("Moss"), say("Asked.")];
  await its.send(earlier, "How many boxes?", { turns: 2 });
  expect(given.moss![1]).toContain("Count the boxes");
  expect(given.moss![1]).toContain(detail);
  expect(given.moss![1]).toContain("How many boxes?");
  await its.send(earlier, "Count them again", { handTo: its.moss });
  expect(given.moss).toHaveLength(3);
  expect(given.reed).toEqual([]);

  // The current chat has Reed, and nothing of the earlier one.
  await notice.press();
  await waitUntil(() => its.opened.length > 0, "the current chat to open");
  const now = its.opened[0]!;
  // The chat it opened is the team's own now.
  expect(await its.openChat()).toBe(now);
  expect(now).not.toBe(earlier);
  expect(its.task(now)!.teamChat!.botIds).toEqual([its.lark, its.reed]);
  expect((await its.notice(now)).words).toEqual(HIDDEN);
  expect(its.receives(now)).toBeNull();
  await its.send(now, "How many are left?", { handTo: its.reed });
  expect(given.moss![2]).toContain("Count them again");
  expect(given.reed).toHaveLength(1);
  expect(given.reed![0]).toContain("How many are left?");
  expect(given.reed![0]).not.toContain("Count them again");
  expect(given.reed![0]).not.toContain(REFERENCE);
  expect(given.reed![0]).not.toContain(detail);
  expect(given.moss).toHaveLength(3);
  // The earlier chat has all of its messages, and is still open to more.
  const said = its.me.client.state.transcripts[earlier]!.items.filter(
    (item) => item.role === "user",
  );
  expect(said.length).toBeGreaterThanOrEqual(5);
  expect((await its.notice(earlier)).words[1]).toBe(
    "This chat still has Lark and Moss. The team now has Lark and Reed.",
  );
});

it("#6676: a chat through the lead says whom the lead may still ask, and a new lead is named", async () => {
  const its = await world("lead");
  await its.change(its.team(its.reed, "lead"));
  expect((await its.notice(its.earlier)).words[0]).toBe("The team changed.");
  expect(its.receives(its.earlier)).toBe("Messages here go to Lark, who may still ask Moss.");
  its.next.lark = [ask("Moss"), say("Asked.")];
  await its.send(its.earlier, "How many boxes?", { turns: 2 });
  expect(its.given.moss).toHaveLength(1);
  expect(its.given.moss![0]).toContain("Count the boxes");
  expect(its.given.moss![0]).not.toContain(REFERENCE);
  expect(its.given.reed).toEqual([]);

  await its.change(its.team(its.moss, "lead", its.moss));
  expect((await its.notice(its.earlier)).words).toEqual([
    "The team changed.",
    "Moss leads the team now, and Lark still leads here. The current chat starts empty.",
    "Open current chat",
  ]);
  // Back as it was, it is the current chat again.
  await its.change(its.team(its.moss, "lead"));
  expect((await its.notice(its.earlier)).words).toEqual(HIDDEN);
  expect(its.receives(its.earlier)).toBeNull();
});

/** Give the same brief in both chats. Only Team chat shares the earlier order reference. */
async function compareInputs(
  its: Awaited<ReturnType<typeof world>>,
  now: string,
  shared: boolean[],
) {
  for (const key of [its.earlier, now]) {
    its.next.lark = [ask("Moss"), say("Asked.")];
    await its.send(key, "How many boxes?", { turns: 2 });
  }
  expect(its.given.moss).toHaveLength(2);
  for (const words of its.given.moss!) expect(words).toContain("Count the boxes");
  expect(its.given.moss!.map((words) => words.includes(REFERENCE))).toEqual(shared);
  expect(its.given.reed).toEqual([]);
}

it("#6677: a Team chat kept after the team went through its lead says it still shares, and leads to the chat that doesn't", async () => {
  const its = await world("open");
  await its.change(its.team(its.moss, "lead"));
  const notice = await its.notice(its.earlier);
  expect(notice.words).toEqual([
    "The team now works through the lead.",
    "Any bot in this chat may still see messages here. In the current chat, each other bot sees only what it's asked. The current chat starts empty.",
    "Open current chat",
  ]);
  expect(its.receives(its.earlier)).toBe(
    "Messages here go to Lark, or the bot you name with @. Moss may still see them.",
  );
  await notice.press();
  await waitUntil(() => its.opened.length > 0, "the current chat to open");
  const now = its.opened[0]!;
  // The chat it opened is the team's own now.
  expect(await its.openChat()).toBe(now);
  await its.send(now, REFERENCE);
  await compareInputs(its, now, [true, false]);
});

it("#6677: a Team chat's own way on is as it was, and the box says who receives in the earlier chat", async () => {
  const its = await world("lead");
  await its.change(its.team(its.moss, "open"));
  const notice = await its.notice(its.earlier);
  expect(notice.words).toEqual([
    "The team now uses a Team chat.",
    "In this chat, your messages still go to Lark by default. Start a message with @ to send just that message to another bot. Any bot on the team may see messages in the Team chat. It starts empty.",
    "Open Team chat",
  ]);
  expect(its.receives(its.earlier)).toBe("Messages here go to Lark, who may still ask Moss.");
  await notice.press();
  await waitUntil(() => its.opened.length > 0, "the Team chat to open");
  const now = its.opened[0]!;
  expect(await its.openChat()).toBe(now);
  await its.send(now, REFERENCE);
  await compareInputs(its, now, [false, true]);
});

it("#6677: each chat says how it began to share, whatever the team chose since, until the team is as it was", async () => {
  const its = await world("open");
  await its.change(its.team(its.reed, "lead"));
  // Another helper and another way to share at once: both are said.
  expect((await its.notice(its.earlier)).words).toEqual([
    "The team changed.",
    "This chat still has Lark and Moss. The team now has Lark and Reed. Any bot in this chat may still see messages here. In the current chat, each other bot sees only what it's asked. The current chat starts empty.",
    "Open current chat",
  ]);
  const shares = "Messages here go to Lark, or the bot you name with @. Moss may still see them.";
  expect(its.receives(its.earlier)).toBe(shares);
  await its.change(its.team(its.moss, "lead"));
  const asked = await its.openChat();
  expect(its.receives(its.earlier)).toBe(shares);
  expect([(await its.notice(asked)).words, its.receives(asked)]).toEqual([HIDDEN, null]);
  // Back to Team chat, the older chat is the current one again, and the notice is in the other.
  await its.change(its.team(its.moss, "open"));
  expect(await its.openChat()).toBe(its.earlier);
  expect([(await its.notice(its.earlier)).words, its.receives(its.earlier)]).toEqual([
    HIDDEN,
    null,
  ]);
  expect((await its.notice(asked)).words[0]).toBe("The team now uses a Team chat.");
  expect(its.receives(asked)).toBe("Messages here go to Lark, who may still ask Moss.");
});

it("#8155: the Mac keeps a waiting helper in the chat after a hundred newer requests", async () => {
  const { pauseRuns, me, next, earlier: key, lark, moss } = await world("open");
  next[moss] = [{ type: "ask", id: "count", kind: "question", prompt: "How many?" }];
  await me.apply({
    type: "sendMessage",
    key,
    text: "Count",
    mode: "auto",
    attachmentIds: [],
    handTo: moss,
  });
  await until(me.client, (s) => s.tasksByBot[moss]?.some((t) => t.waitingFor === "question"));
  pauseRuns!(true, true);
  await fillTeamHistory(me.client, key, moss);
  const read = await me.apply({ type: "readTeamAsked", key, stamp: stamp(me.client) });
  if (read.status !== "read") throw new Error("Missing team history");
  expect(read.more).toBe(true);
  const view = openChat(me.client.state.transcripts[key]!, lark, {
    asked: read.asked,
    entries: [],
  });
  expect(view.items.find((item) => item.team?.kind === "needs")?.team).toMatchObject({
    ask: { botId: moss },
  });
});
