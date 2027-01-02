// Try again on the card of a run whose agent was missing or not signed in, pressed against a real
// engine in this process with two other computers joined to it, after the bot may have moved: its
// words and files go to the computer and plan it ran on, or nowhere. Every person, agent, plan,
// computer, question and file is a stand-in.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentLook, type ScriptStep } from "@clawtrate/agents";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { createEngineSession } from "../../engine-client/src/index.ts";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { otherComputer, SIGNED_IN } from "../../engine-client/test/other-computer.ts";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const WAITS: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Go on?" }];
const QUESTION = "Which bed is dry?";
const NOTE = "Bed 3 is dry.\n";
const CHANGED = "This bot's setup changed since that run, so it wasn't tried again.";
const UPDATE = "Update the engine to try this again.";
type Why = "not_signed_in" | "not_found" | "auth_required" | "other";
type Place = "there" | "here";

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** An engine's home that has Sam, a Member, and the credential of Sam's device. */
async function withMember() {
  const first = await engine([]);
  await first.close();
  const path = join(first.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db, "sam", "member");
  const credential = addDevice(record, db, "sam", ["read", "operate"]);
  db.close();
  record.close();
  return { home: first.home, credential };
}

const scripted = (turns: ScriptStep[][]) =>
  Object.assign(new ScriptedAgent({ turns, capabilities: { asksEveryTime: true } }), {
    look: SIGNED_IN,
  });

/** An app with the chat `key` open, and the card of one of its runs. */
async function appOf(
  address: string,
  botId: string,
  credential?: string,
  older = false,
  targets = true,
) {
  const me = await peer(address, {
    showsNeedsPlan: true,
    ...(credential !== undefined && { credential }),
    reshape(frame) {
      if (older && frame.t === "welcome") delete frame.sendsAsRun;
      if (!targets && frame.t === "welcome") delete frame.retryTargets;
    },
  });
  await connected(me.client);
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const invoke = (command: unknown) => session.apply(command as never);
  const bridge = { ...bridgeFor(me), invoke } as ReturnType<typeof bridgeFor>;
  type Drawn = Instance & { children: (Drawn | string)[] };
  const textOf = (node: Drawn | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  let shown: ReturnType<typeof create> | undefined;
  let key = "";
  const turns = () => me.client.record(key)!.turns;
  const text = () => textOf(shown!.root as Drawn);
  const tries = () =>
    (shown!.root.findAll((node) => node.type === "button") as Drawn[]).filter(
      (node) => textOf(node) === "Try again",
    );
  return {
    ...{ me, session, store, turns, text },
    async open(chat: string) {
      key = chat;
      await session.apply({ type: "openSession", key });
      await until(me.client, () => me.client.record(key)?.turns.length);
    },
    /** Draws the card of the chat's run `nth`. */
    async card(nth: number) {
      function Card() {
        const { bots, connection, transcripts } = useClawtrateState();
        const transcript = transcripts[key]!;
        const on = { bot: bots.find((each) => each.id === botId)!, taskKey: key, connection };
        return createElement(RunEnding, { run: transcript.runs[nth]!, transcript, ...on } as never);
      }
      await act(async () => {
        shown?.unmount();
        shown = create(createElement(BridgeProvider, { bridge, children: createElement(Card) }));
      });
    },
    offered: () => tries().length > 0,
    /** Whether Try again is the press the card leads with. */
    leads: () => tries()[0]!.props["data-variant"] === "primary",
    /** Presses Try again, then waits until the card says why not, or the new turn `came`. */
    press: (came: (status: string) => boolean = (it) => it !== "queued" && it !== "running") =>
      act(async () => {
        // The run a copy replaces can go with it, so the count alone doesn't say that one came.
        const before = turns().at(-1)!.id;
        // A run refused as it started says so on its card before any press.
        const refusals = () => text().split(CHANGED).length + text().split(UPDATE).length;
        const already = refusals();
        (tries()[0]!.props.onClick as (event: object) => void)({});
        const over = () => turns().at(-1)!.id !== before && came(turns().at(-1)!.status);
        await expect.poll(() => over() || refusals() > already, { timeout: 4_000 }).toBe(true);
      }),
    /** The person's messages and the turns the engine holds. */
    counts: () => [
      me.client.record(key)!.messages.filter(({ role }) => role === "person").length,
      turns().length,
    ],
    sends: () =>
      me.sockets.flatMap((socket) => socket.sent).filter(({ kind }) => kind === "message.send"),
  };
}

/**
 * A chat whose question, with a note, failed for `why` where its bot worked: on the computer "Old
 * mill" (`there`) or the engine's own (`here`), whose programs a fresh look then found ready. The
 * failed agent's later turns are `then`. The person is the owner or, with `member`, Sam. An `older`
 * engine can't hold a retry.
 */
async function failed(
  why: Why,
  place: Place,
  { older = false, targets = true, member = false, then = [ANSWER] as ScriptStep[][] } = {},
) {
  const sam = member ? await withMember() : undefined;
  const fails: ScriptStep[][] = [
    [{ type: "end", outcome: "failed", failure: { kind: why, message: "It didn't start." } }],
    ...then,
  ];
  const codex = scripted(place === "here" ? fails : [ANSWER]);
  // A bot goes to OpenCode only once that has a model for it: it starts on this one (#5968).
  const model = { id: "made-up/model", name: "Made up", isDefault: true, efforts: [], fast: false };
  const opencode = Object.assign(scripted([ANSWER]), {
    look: async () => ({ ...(await SIGNED_IN()), models: [model] }),
  });
  const agents = new Map([
    ["codex", codex],
    ["opencode", opencode],
  ]);
  const e = await engine([], { ...(sam && { home: sam.home }), remoteTurns: true, agents });
  const owner = await peer(e.address);
  const botId = await bot(owner, "Ada", "Helps with the garden.", "full");
  const home = join(e.home, "..", "work-plan");
  mkdirSync(home);
  const plan = { agent: "codex", name: "Work", home };
  const work = (await owner.client.command("subscription.add", plan)).made[0]!;
  // The engine moves a bot only onto a plan its own look found signed in.
  await owner.client.call("agents.look", { subscription: work });
  const mill = await otherComputer(e, owner, place === "there" ? fails : [ANSWER]);
  const barn = await otherComputer(e, owner, [ANSWER], "Barn");
  if (place === "there") await mill.move(botId);
  const app = await appOf(e.address, botId, sam?.credential, older, targets);
  const { me, session } = app;
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = app.store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  const send = (text: string, attachmentIds: string[] = []) =>
    session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds } as never);
  await send(QUESTION, [file]);
  await app.open(key);
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "failed");
  const [turn] = app.turns();
  expect(turn).toMatchObject({ status: "failed", failureKind: why.replaceAll("_", "-") });
  expect(turn!.worksOn).toBe(place === "there" ? mill.machineId : undefined);
  if (place === "here") {
    e.clock.advance(60_000);
    await owner.client.call("agents.look", { fresh: true });
    const ended = turn!.endedAt!;
    await until(me.client, (state) =>
      state.engineAgents?.some((each) => each.agent === "codex" && each.lookedAt! > ended),
    );
  }
  await app.card(0);
  /** What each computer's agents were given of the question since it failed: words and files. */
  const given = () => {
    const of = (agent: ScriptedAgent, skip = 0) =>
      agent.started
        .filter(({ text }) => text.includes(QUESTION))
        .slice(skip)
        .map(({ files }) => files.map(({ name, path }) => [name, readFileSync(path, "utf8")]));
    const [there, here] = place === "there" ? [1, 0] : [0, 1];
    return {
      mill: of(mill.agent, there),
      here: [...of(codex, here), ...of(opencode)],
      barn: of(barn.agent),
    };
  };
  /** Moves the bot by its owner; the app is told of it, unless `late`. */
  const move = async (to: Move, late = false) => {
    if (late) me.hold.when = (frame) => frame.t === "shell";
    await act(async () => {
      await MOVES[to]({ botId, work, mill, barn });
      await owner.client.command("bot.rename", { botId, name: "Moved" });
      if (!late) await until(me.client, ({ bots }) => bots.some((each) => each.name === "Moved"));
    });
  };
  return { ...{ e, app, owner, botId, key, codex, send, given, move } };
}

type Moved = {
  botId: string;
  work: string;
  mill: Awaited<ReturnType<typeof otherComputer>>;
  barn: Awaited<ReturnType<typeof otherComputer>>;
};
const MOVES = {
  "another plan on the engine's computer": ({ mill, botId, work }: Moved) => mill.back(botId, work),
  "the engine's computer, on its default": ({ mill, botId }: Moved) => mill.back(botId, "codex"),
  "OpenCode on the engine's computer": ({ mill, botId }: Moved) => mill.back(botId, "opencode"),
  "another computer": ({ barn, botId }: Moved) => barn.move(botId),
  "the first computer": ({ mill, botId }: Moved) => mill.move(botId),
};
type Move = keyof typeof MOVES;
const HERE: Move[] = [
  "another plan on the engine's computer",
  "OpenCode on the engine's computer",
  "another computer",
];
const THERE: Move[] = [...HERE, "the engine's computer, on its default"];

const NOTHING = { mill: [], here: [], barn: [] };
const NOTES = [["beds.txt", NOTE]];

it("#7962: after Claude recovers, both windows and a reopened chat still offer the message and file on Codex", async () => {
  let paid = false;
  const claude = Object.assign(
    scripted([[{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }]]),
    {
      async look(): Promise<AgentLook> {
        return paid
          ? { found: true, signedIn: true, plan: "pro" }
          : { found: true, signedIn: true, noPlanNamed: true };
      },
    },
  );
  const codex = scripted([ANSWER]);
  const agents = new Map([
    ["codex", codex],
    ["claude", claude],
  ]);
  const e = await engine([], { agents });
  const owner = await peer(e.address);
  await connected(owner.client);
  const made = await owner.client.command("bot.create", {
    name: "Ada",
    job: "",
    picture: null,
    agent: "claude",
    subscription: "claude",
    permissions: "full",
  });
  const botId = made.made[0]!;
  const first = await appOf(e.address, botId);
  const { key } = await first.session.apply({ type: "newTask", botId, label: "Beds" });
  await first.session.apply({ type: "openSession", key });
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = first.store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  await first.session.apply({
    type: "sendMessage",
    key,
    text: QUESTION,
    mode: "auto",
    attachmentIds: [file],
  } as never);
  await first.open(key);
  await until(first.me.client, (state) => state.transcripts[key]?.runs[0]?.state === "failed");
  e.clock.advance(60_000);
  await first.me.client.call("agents.look", { fresh: true });
  await until(first.me.client, (state) =>
    state.engineAgents?.some(
      (row) => row.agent === "claude" && row.lookedAt! > first.turns()[0]!.endedAt!,
    ),
  );
  await first.card(0);
  expect(first.text()).toContain("Use Codex instead");
  const second = await appOf(e.address, botId);
  await second.open(key);
  await second.card(0);
  await act(async () => {
    await first.me.client.command("bot.update", { botId, agent: "codex", subscription: "codex" });
    for (const app of [first, second])
      await until(app.me.client, ({ accounts }) =>
        accounts.bindings.some((row) => row.botId === botId && row.account === "codex:codex"),
      );
  });
  expect(first.text()).toContain("Ada now runs on Codex.");
  paid = true;
  e.clock.advance(60_000);
  await act(async () => {
    await second.me.client.call("agents.look", { fresh: true });
    for (const app of [first, second])
      await until(app.me.client, ({ accounts }) =>
        accounts.accounts.some((row) => row.provider === "claude" && row.plan === "pro"),
      );
  });
  const reopened = await appOf(e.address, botId);
  await reopened.open(key);
  await reopened.card(0);
  for (const app of [first, second, reopened]) {
    expect(app.text()).toContain("Ada now runs on Codex.");
    expect(app.text()).not.toContain("paid Claude plan");
    expect(app.offered()).toBe(true);
  }
  expect(codex.started).toHaveLength(0);
  await reopened.press();
  expect(reopened.sends()[0]!.payload).toMatchObject({
    retryOn: { subscription: "codex", worksOn: null },
  });
  expect(codex.started).toHaveLength(1);
  const sent = codex.started[0]!;
  expect(sent.text).toContain(QUESTION);
  expect(sent.files.map(({ name, path }) => [name, readFileSync(path, "utf8")])).toEqual(NOTES);
});

it.each([
  ["not_signed_in", false, "Sign in to Codex on Old mill, then try again."],
  ["not_found", false, "Install Codex on Old mill, then try again."],
  // A Member isn't told the names of the owner's computers.
  ["not_signed_in", true, "Sign in to Codex on the other computer, then try again."],
] as const)(
  "#9545: a run that failed on another computer (%s, a Member: %s) says what helps there, before Try again",
  async (why, member, line) => {
    const { app, move } = await failed(why, "there", { member });
    expect(app.text()).toContain(line);
    if (member) expect(app.text()).not.toContain("Old mill");
    expect([app.offered(), app.leads()]).toEqual([true, false]);
    // Its bot works elsewhere since: that computer no longer matters to it. A Member isn't told of
    // the move, and the engine refuses their press (#7395).
    if (member) return;
    await move("the engine's computer, on its default");
    expect(app.text()).not.toContain("then try again");
  },
);

it("#9545: a run that failed on the engine's own computer and can go again still leads with Try again", async () => {
  const { app } = await failed("not_signed_in", "here");
  expect(app.leads()).toBe(true);
  expect(app.text()).not.toContain("then try again");
});

it.each(["here", "there"] as const)(
  "#7860: an older engine retries a failed message and file only as the run ran %s",
  async (place) => {
    const { app, given } = await failed("other", place, { targets: false });
    const run = app.turns()[0]!.id;
    expect(app.offered()).toBe(true);
    expect(app.text()).not.toContain(UPDATE);
    await app.press();
    expect(app.sends()).toHaveLength(2);
    expect(app.sends()[1]!.payload).toMatchObject({ asRun: run });
    expect(app.sends()[1]!.payload).not.toHaveProperty("retryOn");
    expect(given()).toEqual({ ...NOTHING, [place === "there" ? "mill" : "here"]: [NOTES] });
  },
);

it.each([
  ["here", "another plan on the engine's computer"],
  ["here", "another computer"],
  ["there", "the engine's computer, on its default"],
] as const)(
  "#7860: an older engine needs an update to retry a failure %s after a move to %s",
  async (place, to) => {
    const { app, move, given } = await failed("other", place, { targets: false });
    await move(to);
    expect(app.offered()).toBe(false);
    expect(app.text()).toContain(UPDATE);
    expect(app.sends()).toHaveLength(1);
    expect(given()).toEqual(NOTHING);
  },
);

it("#7860: a move the app hasn't heard of stops an older engine's retry", async () => {
  const { app, move, given } = await failed("other", "here", { targets: false });
  await move("another computer", true);
  expect(app.offered()).toBe(true);
  await app.press();
  expect(app.text()).toContain(CHANGED);
  expect(given()).toEqual(NOTHING);
});

it("#7860: a failed run asks for an update when the engine supports neither retry check", async () => {
  const { app } = await failed("other", "here", { older: true, targets: false });
  expect(app.offered()).toBe(false);
  expect(app.text()).toContain(UPDATE);
  expect(app.sends()).toHaveLength(1);
});

it.each([
  ["the same", false],
  ["another", true],
] as const)(
  "#7395: a Member's Try again runs only where its run ran, with %s setup now",
  async (_, moved) => {
    const { app, botId, owner, given } = await failed("other", "there", { member: true });
    const client = app.me.client;
    expect(client.state.workMachines).toBeUndefined();
    expect(client.state.connection.retryTargets).toBe(false);
    expect(client.state.bots.find((bot) => bot.id === botId)?.worksOn).toBeUndefined();
    const command = client.command.bind(client);
    let sent = false;
    client.command = async (kind, payload, outgoing) => {
      if (kind === "message.send" && !sent) {
        sent = true;
        if (moved)
          await owner.client.command("bot.relocate", {
            botId,
            worksOn: null,
            subscription: "codex",
          });
      }
      return command(kind, payload, outgoing);
    };
    const before = app.turns()[0]!.id;
    await app.press();
    expect(sent).toBe(true);
    expect(given()).toEqual(moved ? NOTHING : { ...NOTHING, mill: [NOTES] });
    for (const { payload } of app.sends().slice(1)) {
      expect(payload).toMatchObject({ asRun: before });
      expect(payload).not.toHaveProperty("retryOn");
    }
    expect(app.text()).not.toContain("Old mill");
    if (moved) expect(app.counts()).toEqual([1, 1]);
  },
);

/** Of the run's own words: "a run" on that place that failed for `why`. */
const RUNS: [Why, Place, string, Move[]][] = [
  ["not_signed_in", "there", "a run signed out on another computer", THERE],
  ["not_found", "there", "a run whose agent another computer didn't have", THERE],
  ["auth_required", "there", "a run another computer's agent wanted a sign-in for", THERE],
  // Moved to another plan or computer, its card offers no Try again (`run-sign-in-card.test.ts`).
  ["not_signed_in", "here", "a run signed out here", ["OpenCode on the engine's computer"]],
  ["not_found", "here", "a run whose agent wasn't here", HERE],
  ["auth_required", "here", "a run its agent here wanted a sign-in for", HERE],
];

for (const [why, place, run, moves] of RUNS) {
  const ORIGINAL = { ...NOTHING, [place === "there" ? "mill" : "here"]: [NOTES] };
  const members = place === "there" ? [false, true] : [false];

  it.each(members)(
    `#6697: Try again on ${run} goes once, with its file, to where it ran while its bot is there (Member: %s)`,
    async (member) => {
      const { app, given } = await failed(why, place, { member });
      await app.press();
      expect(given()).toEqual(ORIGINAL);
    },
  );

  const changedPlan = (to: Move) =>
    why === "not_found" &&
    (to === "another plan on the engine's computer" || to === "OpenCode on the engine's computer");
  const named = moves.filter(changedPlan);
  if (named.length)
    it.each(named)(
      `#7395: moving a bot after a missing program leaves the question and file in place (${place} to %s)`,
      async (to) => {
        const { app, given, move } = await failed(why, place);
        await move(to);
        expect(app.offered()).toBe(false);
        expect(app.text()).toContain("was missing on");
        expect(app.text()).toContain("Your next message uses");
        expect(app.sends()).toHaveLength(1);
        expect(app.counts()).toEqual([1, 1]);
        expect(given()).toEqual(NOTHING);
      },
    );

  it.each(moves.filter((to) => !changedPlan(to)))(
    `#6697: Try again on ${run} gives nothing to any agent once its bot moved to %s, and says why`,
    async (to) => {
      const { app, given, move } = await failed(why, place);
      await move(to);
      await app.press();
      expect(given()).toEqual(NOTHING);
      expect(app.counts()).toEqual([1, 1]);
      expect(app.text()).toContain(CHANGED);
    },
  );

  it.each(members)(
    `#6697: Try again on ${run} gives nothing to any agent when pressed before the app hears of the move (Member: %s)`,
    async (member) => {
      const { app, given, move } = await failed(why, place, { member });
      await move("another plan on the engine's computer", true);
      expect(app.me.client.state.bots.some(({ name }) => name === "Moved")).toBe(false);
      await app.press();
      expect(given()).toEqual(NOTHING);
      expect(app.counts()).toEqual([1, 1]);
      expect(app.text()).toContain(CHANGED);
    },
  );

  it.each([undefined, moves[0]!])(
    `#6697: ${run} sends nothing to an older engine and asks for an update if Try again is offered (moved to: %s)`,
    async (to) => {
      const { app, given, move } = await failed(why, place, { older: true });
      if (to) await move(to);
      if (to && changedPlan(to)) {
        expect(app.offered()).toBe(false);
        expect(app.sends()).toHaveLength(1);
        expect(app.counts()).toEqual([1, 1]);
        expect(given()).toEqual(NOTHING);
        return;
      }
      await app.press();
      expect(given()).toEqual(NOTHING);
      expect(app.counts()).toEqual([1, 1]);
      expect(app.sends()).toHaveLength(1);
      expect(app.text()).toContain(UPDATE);
    },
  );
}

/** The bot moves while its retry waits behind another turn, so that the retry is refused as it starts. */
async function refusedAtStart(place: Place, to: Move) {
  const at = await failed("not_signed_in", place, { then: [WAITS, ANSWER] });
  const { app, send, move } = at;
  await send("Wait for me.");
  await until(app.me.client, () => app.turns()[1]?.status === "running");
  await until(app.me.client, (state) => state.transcripts[at.key]!.runs[1]?.pendingCards.length);
  await app.press((status) => status === "queued");
  await move(to);
  await act(async () => {
    await app.me.client.stopTurn(at.key, app.turns()[1]!.id);
    await until(app.me.client, () => app.turns()[2]?.status === "failed");
  });
  expect(app.turns()[2]).toMatchObject({ failureKind: "other", handed: false });
  expect(app.turns()[2]!.failureMessage).toContain(CHANGED);
  expect(at.given()).toEqual(NOTHING);
  return at;
}

it.each([
  ["there", "another plan on the engine's computer"],
  ["there", "OpenCode on the engine's computer"],
  ["there", "another computer"],
  ["here", "OpenCode on the engine's computer"],
  ["here", "another computer"],
] as const)(
  "#6697: a retry of a run %s that was refused as it started, its bot by then on %s, gives nothing to any agent when tried again itself",
  async (place, to) => {
    const { app, given } = await refusedAtStart(place, to);
    const refused = app.turns()[2]!.id;
    await app.card(2);
    await app.press();
    expect(given()).toEqual(NOTHING);
    expect(app.turns().at(-1)!.id).toBe(refused);
    expect(app.counts()).toEqual([3, 3]);
  },
);

it("#6697: the same after the engine restarted", async () => {
  const to = "another plan on the engine's computer";
  const { app, e, botId, key, given } = await refusedAtStart("there", to);
  app.me.client.stop();
  await e.close();
  const codex = scripted([ANSWER]);
  const agents = new Map([["codex", codex]]);
  const next = await engine([], { home: e.home, remoteTurns: true, agents });
  const again = await appOf(next.address, botId);
  await again.open(key);
  const refused = again.turns()[2]!.id;
  await again.card(2);
  await again.press();
  expect(again.turns().at(-1)!.id).toBe(refused);
  expect(codex.started).toEqual([]);
  expect(given()).toEqual(NOTHING);
  expect(again.counts()).toEqual([3, 3]);
});

it("#6697: once its bot is back where the run was, a retry refused as it started goes there once, with its file", async () => {
  const { app, given, move } = await refusedAtStart("there", "another computer");
  await move("the first computer");
  await app.card(2);
  await app.press();
  expect(given()).toEqual({ ...NOTHING, mill: [NOTES] });
  // The copy took the place of the one that never ran.
  expect(app.counts()).toEqual([3, 3]);
});
