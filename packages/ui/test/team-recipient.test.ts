// Who a message goes to in a bot team's chat, through the real composer on a real engine: which bots
// "@" says are outside the team, and the names of the message box and Send, both ways a team shares
// its messages. Each bot's scripted agent keeps what it was given, so a check reads who got what.
import { mkdirSync } from "node:fs";
import { basename } from "node:path";
import { createElement, type ComponentProps } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import type { BotTeam } from "@clawtrate/core";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { teamSendName } from "../src/team-chat/at-team.tsx";
import { teamReceives } from "../src/team-chat/TeamStart.tsx";
import { TeamHeading } from "../src/TeamChat.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  storage,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
// Its names can be read one by one, as a browser's can.
beforeAll(() => {
  Object.defineProperties(localStorage, {
    length: { get: () => storage.size },
    key: { value: (at: number) => [...storage.keys()][at] ?? null },
  });
});

/** What a part of the page reads as, with what its components draw. */
const readAs = (node: unknown): string =>
  typeof node === "string" ? node : (node as { children: unknown[] }).children.map(readAs).join("");

type Route = BotTeam["route"];
const ROUTES: Route[] = ["lead", "open"];
const EARLIER = "The order reference is QX-7731.";
const WORDS = "How many labels are left?";
const NOT_HERE = "Not in this team";

/** Agents that say one thing each turn, and keep what each bot's turn was given, by its folder. */
function listening(given: Record<string, string[]>): AgentAdapter {
  return {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      mkdirSync(input.cwd, { recursive: true });
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          (given[basename(input.cwd)] ??= []).push(`${turn.context ?? ""}\n${turn.text}`);
          turns.push([{ type: "say", pieces: ["Noted."] }]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
}

/** Lark leads Moss, Reed is in no team, and Lark was already told something in the team's chat. */
async function shop(route: Route) {
  const given: Record<string, string[]> = {};
  const { address } = await engine([], { agents: new Map([["codex", listening(given)]]) });
  const me = await peer(address);
  const lark = await bot(me, "Lark");
  const moss = await bot(me, "Moss");
  const reed = await bot(me, "Reed");
  const members = [lark, moss].map((botId) => ({ botId, role: "" }));
  const team = { name: "Parcel", goal: "", example: "", leadBotId: lark, route };
  const { teamId } = await me.apply({
    ...{ type: "createBotTeam", team: { ...team, members }, stamp: stamp(me.client) },
  });
  const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({
    ...{ type: "sendMessage", key, text: EARLIER, mode: "auto", attachmentIds: [] },
  });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  /** The team with these bots from now on, the first its lead; the chat keeps the ones it began with. */
  const now = async (botIds: string[]) => {
    const { revision } = me.client.state.botTeams!.find((each) => each.id === teamId)!;
    await me.apply({
      ...{ type: "updateBotTeam", teamId, revision, stamp: stamp(me.client) },
      team: {
        ...{ ...team, leadBotId: botIds[0]! },
        members: botIds.map((botId) => ({ botId, role: "" })),
      },
    });
    await until(me.client, (state) =>
      state.botTeams!.some((each) => each.id === teamId && each.revision > revision),
    );
  };
  return { me, key, teamId, lark, moss, reed, given, now };
}
type Shop = Awaited<ReturnType<typeof shop>>;

/** The team chat's message box as the conversation draws it. */
function boxOf({ me, key, teamId }: Shop, more: { inTeam?: false } = {}) {
  const said: string[] = [];
  const how: Partial<ComponentProps<typeof Composer>> = {};
  const Here = () => {
    const state = useClawtrateState();
    const team = state.botTeams!.find((each) => each.id === teamId)!;
    const { teamChat, botId } = Object.values(state.tasksByBot)
      .flat()
      .find((task) => task.key === key)!;
    const composer = createElement(Composer, {
      bot: state.bots.find((each) => each.id === botId)!,
      gateway: `engine:${key}`,
      gatewayId: state.connection.gatewayId,
      taskKey: key,
      transcript: state.transcripts[key],
      connected: true,
      notesHost: {} as HTMLElement,
      notices: [],
      needsYou: null,
      onReview() {},
      onNotice() {},
      onDismissNotice() {},
      onClearNotices() {},
      onAnnounce: (words: string) => void said.push(words),
      focusRef: { current: null },
      limits: null,
      canAnswer: true,
      team:
        more.inTeam === false
          ? null
          : {
              ...{ name: team.name, atWork: teamChat!.atWork },
              members: team.members.map((member) => member.botId),
              open: teamChat!.route === "open" ? { botIds: teamChat!.botIds, empty: false } : null,
              receives: teamReceives(team, teamChat!, state.bots),
            },
      ...how,
    });
    const value = { gatewayId: null, tasks: [], open() {}, bot: () => null, engine: true };
    return createElement(ThreadLinksContext.Provider, { value }, composer);
  };
  const drawn = () =>
    createElement(BridgeProvider, { bridge: bridgeFor(me), children: createElement(Here) });
  let tree: Renderer;
  const byId = (id: string) => tree.root.findAllByProps({ "data-testid": id })[0];
  const field = () => byId("composer-input")!.props;
  const row = (name: string) => tree.root.findAllByProps({ "data-name": name })[0];
  const box = {
    said,
    open: () => act(() => void (tree = create(drawn()))),
    leave: () => act(() => tree.unmount()),
    /** Draws it again with these, as a connection that comes or goes does. */
    async as(next: Partial<ComponentProps<typeof Composer>>) {
      Object.assign(how, next);
      await act(() => tree.update(drawn()));
    },
    text: () => field().value,
    /** What the empty field shows, what it is called, and what Send is called and shows. */
    names: () => {
      const { "aria-label": send, title } = byId("send")!.props;
      return [field().placeholder, field()["aria-label"], send, title];
    },
    line: () => (byId("hand-to") ? readAs(byId("hand-to")!) : null),
    /** Who gets what is written there, where the team has changed since. */
    receives: () => (byId("team-receives") ? readAs(byId("team-receives")!) : null),
    type: (value: string) =>
      act(() =>
        (field().onChange as (event: unknown) => void)({
          target: { value, selectionStart: value.length },
        }),
      ),
    press: (key: string) =>
      act(async () => {
        const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} };
        const event = { key, preventDefault() {}, stopPropagation() {}, currentTarget };
        const nativeEvent = { isComposing: false };
        (field().onKeyDown as (event: unknown) => void)({ ...event, nativeEvent });
      }),
    /** The bots "@" lists, each as it reads. */
    async listed(query: string, first: string, before = "") {
      await box.type(`${before}@${query}`);
      await waitUntil(() => row(first) !== undefined, `${first} in the @ list`);
      return tree.root.findAllByProps({ "data-kind": "bot" }).map((each) => readAs(each));
    },
    async choose(name: string) {
      await box.listed(name, name);
      await act(() => (row(name)!.props.onClick as () => void)());
    },
    /** The chip's own way back to the lead. */
    clear: () =>
      act(() =>
        (
          tree.root
            .findAllByProps({ className: "chip-remove" })
            .find((each) => String(each.props["aria-label"]).startsWith("Send to"))!.props
            .onClick as () => void
        )(),
      ),
  };
  return box;
}

describe('which bots "@" says are outside the team (#6678)', () => {
  it("#6678: Through the lead, @ marks a bot outside the team, also when filtered by name, and a teammate reads as before", async () => {
    const box = boxOf(await shop("lead"));
    await box.open();
    expect(await box.listed("", "Reed")).toEqual(["@MossBot", `@Reed${NOT_HERE}`]);
    expect(await box.listed("Re", "Reed")).toEqual([`@Reed${NOT_HERE}`]);
    expect(await box.listed("Mo", "Moss")).toEqual(["@MossBot"]);
    // Named later in the words, for the lead to read, it is marked the same.
    expect(await box.listed("Re", "Reed", "Ask ")).toEqual([`@Reed${NOT_HERE}`]);
    await box.leave();
  });

  it("#6678: the bot chosen from outside the team is said to be, before Send and after coming back, and gets that message alone", async () => {
    const world = await shop("lead");
    const box = boxOf(world);
    await box.open();
    await box.choose("Reed");
    await box.type(WORDS);
    const line =
      "Reed isn't in this team. Only this message goes to Reed. Lark reads it on its next run.";
    expect(box.line()).toContain(line);
    expect(box.said).toEqual([line]);
    await box.leave();
    await box.open();
    expect(box.line()).toContain(line);
    await box.press("Enter");
    await waitUntil(() => world.given[world.reed] !== undefined, "Reed's run");
    expect(world.given[world.reed]).toHaveLength(1);
    expect(world.given[world.reed]![0]).toContain(WORDS);
    expect(world.given[world.reed]![0]).not.toContain("QX-7731");
    expect([world.given[world.moss], world.given[world.lark]!.length]).toEqual([undefined, 1]);
    await box.leave();
  });

  it("#6678: a teammate chosen with @ is not said to be outside the team, either way the team shares", async () => {
    for (const route of ROUTES) {
      const box = boxOf(await shop(route));
      await box.open();
      await box.choose("Moss");
      expect(box.line()).toContain(route === "open" ? "Only Moss answers." : "goes to Moss.");
      expect(box.line()).not.toContain("in this team");
      await box.leave();
    }
  });

  it("#6678: once a helper is replaced, its earlier chat marks it and not the bot that took its place", async () => {
    for (const route of ROUTES) {
      const world = await shop(route);
      const box = boxOf(world);
      await world.now([world.lark, world.reed]);
      await box.open();
      expect(await box.listed("", "Moss")).toEqual(
        route === "open"
          ? [
              "@LarkLeads, and answers when nobody is namedBot",
              `@Moss${NOT_HERE}. Only Moss answersBot`,
            ]
          : [`@Moss${NOT_HERE}`, "@ReedBot"],
      );
      await box.choose("Moss");
      expect(box.line()).toContain("Moss isn't in this team. ");
      await box.leave();
    }
  });

  it("#6678: a chat of no team lists its bots as before", async () => {
    const box = boxOf(await shop("lead"), { inTeam: false });
    await box.open();
    expect(await box.listed("", "Reed")).toEqual(["@MossBot", "@ReedBot"]);
    await box.choose("Reed");
    expect(box.line()).toContain("Only this message goes to Reed.");
    expect(box.line()).not.toContain("in this team");
    await box.leave();
  });
});

describe("who may see a Team chat whose helper was replaced (#6676)", () => {
  /** What the sheet behind the chat's heading says of who may see it. */
  async function sheet({ me, key, teamId, lark }: Shop) {
    const { bots, botTeams, tasksByBot } = me.client.state;
    const heading = createElement(TeamHeading, {
      team: botTeams!.find((each) => each.id === teamId)!,
      chat: tasksByBot[lark]!.find((task) => task.key === key)!.teamChat!,
      lead: bots.find((each) => each.id === lark)!,
      ...{ machine: undefined, savedAt: null },
    });
    let tree!: Renderer;
    await act(() => {
      tree = create(createElement(BridgeProvider, { bridge: bridgeFor(me), children: heading }));
    });
    const byId = (id: string) => {
      const matches = tree.root.findAllByProps({ "data-testid": id });
      expect(matches).toHaveLength(1);
      return matches[0]!;
    };
    const click = byId("team-heading").props.onClick;
    if (typeof click !== "function") throw new Error("Expected a team heading button");
    await act(() => void click());
    const words = readAs(byId("who-can-see"));
    await act(() => tree.unmount());
    return words;
  }
  const TEAM = "Any bot on the team may see messages here";
  const HERE = "Any bot in this chat may see messages here";

  it("#6676: its own bots may see it, the former helper named with @ among them, never the team's new one", async () => {
    const world = await shop("open");
    const box = boxOf(world);
    await box.open();
    await box.choose("Moss");
    expect(box.line()).toBe(`Only Moss answers. ${TEAM}.`);
    await box.clear();
    await box.leave();
    expect(await sheet(world)).toContain(TEAM);

    await world.now([world.lark, world.reed]);
    await box.open();
    expect(box.receives()).toBe(
      "Messages here go to Lark, or the bot you name with @. Moss may still see them.",
    );
    await box.choose("Moss");
    expect(box.receives()).toBeNull();
    const line = `Moss isn't in this team. Only Moss answers. ${HERE}.`;
    expect([box.line(), box.said.at(-1)]).toEqual([line, line]);
    const words = await sheet(world);
    expect(words).toContain(`${HERE}, including details from your accounts.`);
    expect(words).not.toContain(TEAM);
    expect([words.includes("Moss"), words.includes("Reed")]).toEqual([true, false]);
    // It is as they say: Moss answers with what was said there, and Reed gets nothing.
    await box.type(WORDS);
    await box.press("Enter");
    await waitUntil(() => world.given[world.moss] !== undefined, "Moss's run");
    expect(world.given[world.moss]![0]).toContain("QX-7731");
    expect(world.given[world.reed]).toBeUndefined();
    await box.leave();
  });
});

const names = (name: string) => [
  ...[`Message ${name}`, `Message ${name}`, `Send to ${name}`, `Send to ${name}`],
];

describe("the message box and Send name who gets the message (#6679)", () => {
  it("#6679: both name the bot chosen with @, then the lead again once it is cleared, either way the team shares", async () => {
    for (const route of ROUTES) {
      const box = boxOf(await shop(route));
      await box.open();
      expect(box.names()).toEqual(names("Lark"));
      await box.choose("Moss");
      expect(box.names()).toEqual(names("Moss"));
      await box.type(WORDS);
      expect(box.names()).toEqual(names("Moss"));
      await box.clear();
      expect(box.names()).toEqual(names("Lark"));
      // Through the lead, the lead reads whom it was for; its Team chat shows that itself.
      expect(box.text()).toBe(route === "open" ? WORDS : `@Moss ${WORDS}`);
      await box.type("");
      await box.choose("Moss");
      await box.press("Backspace");
      expect(box.names()).toEqual(names("Lark"));
      await box.leave();
    }
  });

  it("#6679: a draft that comes back names its bot, also under a new name and while Send waits for the chat", async () => {
    for (const route of ROUTES) {
      const world = await shop(route);
      const box = boxOf(world);
      await box.open();
      await box.choose("Moss");
      await box.type(WORDS);
      await box.leave();
      await world.me.apply({
        ...{ type: "renameBot", botId: world.moss, name: "Fern", seen: "Moss" },
        stamp: stamp(world.me.client),
      });
      await until(world.me.client, (state) => state.bots.some((each) => each.name === "Fern"));
      await box.open();
      expect(box.text()).toBe(WORDS);
      expect(box.names()).toEqual(names("Fern"));
      expect(box.line()).toContain("Fern");
      expect(box.line()).not.toContain("Moss");
      await box.as({ connected: false, holding: "Reading the chat." });
      expect(box.names().slice(0, 3)).toEqual(names("Fern").slice(0, 3));
      await box.as({ connected: true, holding: null });
      await box.press("Enter");
      await waitUntil(() => world.given[world.moss] !== undefined, "the chosen bot's run");
      await box.leave();
    }
  });

  it("#6679: one press of Enter reaches the named bot once and nobody else, and the names are the lead's again", async () => {
    for (const route of ROUTES) {
      const world = await shop(route);
      const box = boxOf(world);
      await box.open();
      await box.choose("Moss");
      await box.type(WORDS);
      expect(box.names()).toEqual(names("Moss"));
      await box.press("Enter");
      await waitUntil(() => world.given[world.moss] !== undefined, "Moss's run");
      await until(
        world.me.client,
        (state) => state.transcripts[world.key]?.items.at(-1)?.handedTo?.botId === world.moss,
      );
      const { given, lark, moss, reed } = world;
      expect([given[lark]!.length, given[moss]!.length, given[reed]]).toEqual([1, 1, undefined]);
      expect(given[moss]![0]).toContain(WORDS);
      // Only a Team chat passes on what was said there before.
      expect(given[moss]![0]!.includes("QX-7731")).toBe(route === "open");
      expect([box.text(), ...box.names()]).toEqual(["", ...names("Lark")]);
      // The next message is the lead's.
      await box.type("Thanks.");
      await box.press("Enter");
      await waitUntil(() => given[lark]!.length === 2, "Lark's run");
      expect([given[lark]![1]!.includes("Thanks."), given[moss]!.length]).toEqual([true, 1]);
      await box.leave();
    }
  });

  it("#6679: a chat of no team keeps its own names while a bot is chosen", async () => {
    const box = boxOf(await shop("lead"), { inTeam: false });
    await box.open();
    await box.choose("Moss");
    await box.type(WORDS);
    expect(box.names()).toEqual(["Message Lark", "Message Lark", "Send", "Send"]);
    await box.leave();
  });

  it("#6679: while the lead works, Send still names who it tells, and how", () => {
    expect(teamSendName("Lark", "steer", false)).toBe("Tell Lark now");
    expect(teamSendName("Lark", "queue", false)).toBe("Send to Lark when it's done");
    expect(teamSendName("Lark", "hold", true)).toBe("Send answer to Lark");
    expect(teamSendName("Lark", "hold", false)).toBe("Wait, then send to Lark");
  });
});

describe("the earlier chat and the team's own, side by side after a change (#6675 to #6679)", () => {
  /** The team's chat of now, opened as its bot's, and what each bot was given since. */
  async function current(world: Shop) {
    const { me, teamId, given } = world;
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
    expect(key).not.toBe(world.key);
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    const before = Object.fromEntries(
      Object.entries(given).map(([id, turns]) => [id, turns.length]),
    );
    const since = () =>
      [world.lark, world.moss, world.reed].map((id) => (given[id] ?? []).slice(before[id] ?? 0));
    return { chat: { ...world, key }, since };
  }
  const got = (since: string[][], words: string) =>
    since.map((turns) => turns.filter((each) => each.includes(words)).length);
  const THERE = "Which box is short?";

  it("#6676 #6679: each chat keeps its own draft and chosen bot, and sends it to that bot alone", async () => {
    for (const route of ROUTES) {
      const world = await shop(route);
      await world.now([world.lark, world.reed]);
      const { chat, since } = await current(world);
      const earlier = boxOf(world);
      await earlier.open();
      await earlier.choose("Moss");
      await earlier.type(WORDS);
      await earlier.leave();
      // Nothing of it is in the team's own chat, where the new helper is a teammate.
      const now = boxOf(chat);
      await now.open();
      expect([now.text(), now.line(), now.receives()]).toEqual(["", null, null]);
      expect(now.names()).toEqual(names("Lark"));
      await now.choose("Reed");
      expect(now.names()).toEqual(names("Reed"));
      expect(now.line()).not.toContain("in this team");
      expect(now.line()).toContain(
        route === "open"
          ? "Only Reed answers. Any bot on the team may see messages here."
          : "Only this message goes to Reed.",
      );
      await now.type(THERE);
      await now.leave();

      await earlier.open();
      expect(earlier.text()).toBe(WORDS);
      expect(earlier.names()).toEqual(names("Moss"));
      expect(earlier.line()).toContain("Moss isn't in this team. ");
      await earlier.press("Enter");
      await waitUntil(() => got(since(), WORDS)[1] === 1, "Moss's run");
      expect(earlier.names()).toEqual(names("Lark"));
      await earlier.leave();
      expect(since().map((turns) => turns.length)).toEqual([0, 1, 0]);

      await now.open();
      expect(now.text()).toBe(THERE);
      expect(now.names()).toEqual(names("Reed"));
      await now.press("Enter");
      await waitUntil(() => got(since(), THERE)[2] === 1, "Reed's run");
      await now.leave();
      expect(since().map((turns) => turns.length)).toEqual([0, 1, 1]);
      // What was said in the earlier chat stays with its bots.
      expect(got(since(), "QX-7731")).toEqual([0, route === "open" ? 1 : 0, 0]);
    }
  });

  it("#6676 #6678 #6679: after the lead left, the earlier chat still names and reaches it, and the team's own the new lead", async () => {
    for (const route of ROUTES) {
      const world = await shop(route);
      await world.now([world.moss, world.reed]);
      const { chat, since } = await current(world);
      const earlier = boxOf(world);
      await earlier.open();
      expect(earlier.receives()).toBe(
        route === "open"
          ? "Messages here go to Lark, or the bot you name with @. Moss may still see them."
          : "Messages here go to Lark, who may still ask Moss.",
      );
      expect(earlier.names()).toEqual(names("Lark"));
      if (route === "open")
        expect(await earlier.listed("", "Lark")).toEqual([
          `@Lark${NOT_HERE}. Still leads here, and answers when nobody is namedBot`,
          "@MossOnly Moss answersBot",
        ]);
      await earlier.type(WORDS);
      await earlier.press("Enter");
      await waitUntil(() => got(since(), WORDS)[0] === 1, "Lark's run");
      await earlier.leave();

      const now = boxOf(chat);
      await now.open();
      expect(now.receives()).toBeNull();
      expect(now.names()).toEqual(names("Moss"));
      await now.type(THERE);
      await now.press("Enter");
      await waitUntil(() => got(since(), THERE)[1] === 1, "Moss's run");
      await now.leave();
      expect(since().map((turns) => turns.length)).toEqual([1, 1, 0]);
      expect(got(since(), "QX-7731")[1]).toBe(0);
    }
  });
});
