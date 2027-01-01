// A bot's change to the person's computers, carried out by their Mac app (#3873). Bots run on the
// scripted agent; the apps are sockets the test drives, and the engine's computer is a stand-in
// name. No computer, app or account here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { MAX_SSH_NAME_CHARS } from "@clawtrate/core";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  checkedAnswer,
  COMPUTER_NAME_CHARS,
  createComputerRequests,
  MAX_HEARD,
  MAX_KEPT_IDS,
  THIS_COMPUTER,
  WHOLE_NAME_CHARS,
  type ComputerCarrier,
  type ComputerRequest,
} from "../src/computer-requests.ts";
import { briefOf } from "../src/devices/brief.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import { COMPUTER_ADD_WORDS } from "../src/computer-adds.ts";
import { COMPUTER_REMOVE_WORDS } from "../src/computer-removals.ts";
import { isNamedIn } from "../src/tools/add-computer.ts";
import { CHANGED, DECLINED } from "../src/tools/asking.ts";
import { COMPUTERS_WORDS } from "../src/tools/computers.ts";
import { TOOLS } from "../src/tools/server.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, createTask, taskIdOf, testRecord } from "./helpers.ts";
import { connect, manualClock, markOwn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const LIST = "List my computers";
const AGAIN = "Connect mini-2 again";
const RENAME = "Call mini-2 Office";
const ADD = "Add my mini-2";
/** What an app of this release says it carries. */
const HERE_ACTIONS = [
  ...["list", "connect-again", "rename", "find", "add"],
  ...["removal", "remove", "forget"],
];
/** What it says to an engine on another computer. */
const ACTIONS = [...HERE_ACTIONS, "ask-add", "ask-remove"];

const SIGNED_IN: AgentLook = {
  found: true,
  signedIn: true,
  models: [{ id: "model-1", name: "Model 1", isDefault: true, efforts: [], fast: false }],
};

const tool = (id: string, name: string, input: Frame = {}): ScriptStep => ({
  type: "tool",
  id,
  tool: name,
  input,
  tell: true,
});

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const own = `c-${++ids}`;
  peer.send({ t, id: own, kind, payload });
  return until(peer, (frame) => frame.id === own && (frame.t === "result" || frame.t === "answer"));
}
const madeBy = (result: Frame) => (result.made as string[])[0]!;

async function snapshotWhen(peer: Peer, taskId: string, done: (shown: Frame) => boolean) {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    if (done(shown)) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function shellOf(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (each) => each.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  return shell;
}

const replies = (shown: Frame) =>
  (shown.messages as Frame[]).filter((each) => each.role === "bot").map((each) => each.text);
const turnsEnded = (count: number) => (shown: Frame) =>
  (shown.turns as Frame[]).filter((turn) => turn.status !== "running" && turn.status !== "queued")
    .length >= count;
const requestOf = (peer: Peer) => until(peer, (frame) => frame.t === "computers.request");
/** Whether `peer` was ever sent a request. */
const askedEver = (peer: Peer) => peer.texts.some((text) => text.includes('"computers.request"'));

/** An app of the owner's on the engine's computer that says it carries requests. */
async function carrier(port: number, computerActions: string[] | null = ACTIONS) {
  const app = await owner(port);
  const said = await send(app, "call", "connection.understands", {
    computers: true,
    ...(computerActions && { computerActions }),
  });
  expect(said).toMatchObject({ ok: true, value: { computers: true } });
  return app;
}

/**
 * An engine on a computer called Studio with one bot, Ada, and her task. Each turn plays the
 * script `plays` names for its message's text. `before` puts into the record what it opens on.
 */
async function engineWith(
  plays: Record<string, ScriptStep[]>,
  permissions = "full",
  before?: (record: EngineRecord, db: DatabaseSync) => void,
  platform: NodeJS.Platform = process.platform,
) {
  const home = join(tempDir("computers-"), "h");
  if (before !== undefined) {
    mkdirSync(home, { mode: 0o700 });
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    before(record, db);
    db.close();
    record.close();
  }
  const capabilities = { canSteer: true };
  /** Each turn's text, as the bot's program was given it. */
  const given: string[] = [];
  const instructions: string[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    look: async () => SIGNED_IN,
    async openSession(input) {
      instructions.push(input.instructions);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, capabilities }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          const played = Object.keys(plays).find((text) => turn.text.includes(text));
          given.push(turn.text);
          turns.push(played === undefined ? [{ type: "say", pieces: ["Noted."] }] : plays[played]!);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    home,
    env: {},
    ownerSecret: SECRET,
    agents: new Map(KNOWN_AGENTS.map((kind) => [kind, adapter] as const)),
    clock: manualClock(),
    computer: { host: "Studio.local", os: "darwin", arch: "arm64" },
    control: { platform },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const bot = { name: "Ada", job: "Plans.", agent: "claude", permissions };
  const botId = madeBy(await send(peer, "command", "bot.create", bot));
  const ready = (each: Frame) => each.id === botId && each.status === "ready";
  while (!((await shellOf(peer)).bots as Frame[]).some(ready))
    await new Promise((resolve) => setTimeout(resolve, 5));
  const taskId = madeBy(await send(peer, "command", "task.create", { botId, title: "Chores" }));
  const say = (text: string, by: Peer = peer) =>
    send(by, "command", "message.send", { taskId, text });
  /** A device paired with a code, welcomed, with its session's id. */
  const pairDevice = async () => {
    const { value } = await send(peer, "call", "device.code.create", {});
    const device = await connect(engine.port);
    device.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: (value as Frame).code, name: "Laptop" },
    });
    const welcome = await device.next();
    expect(welcome).toMatchObject({ t: "welcome", scopes: ["read", "operate", "manage"] });
    return { device, id: String((welcome.device as Frame).id) };
  };
  return {
    ...{ engine, home, peer, botId, taskId, say, pairDevice, given, instructions },
    ended: (count: number) => snapshotWhen(peer, taskId, turnsEnded(count)),
  };
}

function withUpdate(
  e: Awaited<ReturnType<typeof engineWith>>,
  app = "local",
  computer = "Studio",
  list = false,
) {
  const reason = list ? "list computers in chat" : "make this change";
  return `This version of Clawtrate on ${computer} can't ${reason}.\nEnd your reply with [Open Updates](clawtrate-setting:place/updates/${e.engine.engineId}/${app})`;
}

describe("#3873: a bot's tools for the person's computers, carried out by their Mac app", () => {
  it("#3873: both tools are offered with no app seen since the engine started, and a call says the list is unavailable", async () => {
    expect(TOOLS.map((each) => each.name)).toEqual(
      expect.arrayContaining(["list_computers", "connect_computer_again"]),
    );
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    await e.say(LIST);
    expect(replies(await e.ended(1))).toEqual([
      "The computer list in Clawtrate on Studio is unavailable.",
    ]);
  });

  it("#3873: an older app of the owner's open on the engine's computer gets its own Updates link", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    // It follows the shell, as an app does, and never says it carries requests.
    const older = await owner(e.engine.port);
    older.send({ t: "follow", stream: "shell" });
    await until(older, (frame) => frame.t === "shell");
    await e.say(LIST);
    expect(replies(await e.ended(1))).toEqual([withUpdate(e, "local", "Studio", true)]);
  });

  it("#3873: a list goes to the app that carries requests, holds only its action, and gives the bot the engine's own ids", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(app);
    expect(Object.keys(request).sort()).toEqual(["action", "requestId", "t"]);
    expect(request.action).toBe("list");
    const listed = [{ id: "home-1", name: "mini-2", kind: "ssh", connected: false }];
    const taken = await send(app, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed, found: ["pi"] },
    });
    expect(taken).toMatchObject({ ok: true });
    const [said] = replies(await e.ended(1)) as string[];
    expect(said).toMatch(
      /^The computers in Clawtrate on Studio:\n- mini-2 \(id c[0-9a-f]{12}\): not connected, added over SSH\nFound on Studio and not added yet:\n- pi$/u,
    );
    expect(said).not.toContain("home-1");
  });

  it("#3873: an id goes back only to the app that listed it, as that app's own, and never to another Mac's app", async () => {
    const plays: Record<string, ScriptStep[]> = { [LIST]: [tool("list", "list_computers")] };
    const e = await engineWith(plays);
    // The app on the engine's computer, and the app of another Mac of the owner's, marked as theirs.
    const here = await carrier(e.engine.port);
    const { device: laptop, id } = await e.pairDevice();
    await markOwn(e.peer, laptop, id);
    expect(await send(laptop, "call", "connection.understands", { computers: true })).toMatchObject(
      {
        value: { computers: true },
      },
    );
    await e.say(LIST);
    const request = await requestOf(here);
    const listed = [{ id: "home-1", name: "mini-2", kind: "ssh", connected: false }];
    await send(here, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed },
    });
    const [said] = replies(await e.ended(1)) as string[];
    const given = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    plays[AGAIN] = [tool("again", "connect_computer_again", { computer: given })];
    await e.say(AGAIN);
    const connecting = await requestOf(here);
    expect(connecting).toMatchObject({ action: "connect-again", computer: "home-1" });
    await send(here, "call", "computers.answer", {
      requestId: connecting.requestId,
      answer: { outcome: "connected", name: "mini-2" },
    });
    expect(replies(await e.ended(2)).at(-1)).toBe("mini-2 is connected.");
    // The app on the engine's computer goes: its id is known no more, and the laptop is asked nothing.
    here.socket.close();
    await here.closed;
    await e.say(AGAIN);
    expect(replies(await e.ended(3)).at(-1)).toBe(COMPUTERS_WORDS.listAgain);
    expect(askedEver(laptop)).toBe(false);
  });

  it("#3873: a bot that asks first has a card that names the computer, only the owner allows it, an unknown id gets none, and an app gone in the middle leaves it unknown", async () => {
    const plays: Record<string, ScriptStep[]> = { [LIST]: [tool("list", "list_computers")] };
    const e = await engineWith(plays, "ask");
    const app = await carrier(e.engine.port);
    const { device } = await e.pairDevice();
    await e.say(LIST);
    const { requestId } = await requestOf(app);
    const listed = [{ id: "home-1", name: "mini-2", kind: "ssh", connected: false }];
    await send(app, "call", "computers.answer", { requestId, answer: { listed } });
    const [said] = replies(await e.ended(1)) as string[];
    const given = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    plays[AGAIN] = [
      tool("unknown", "connect_computer_again", { computer: "home-1" }),
      tool("again", "connect_computer_again", { computer: given }),
    ];
    await e.say(AGAIN);
    const cards = (shown: Frame) => shown.requests as Frame[];
    const shown = await snapshotWhen(e.peer, e.taskId, (each) => cards(each).length > 0);
    // The app's own id, which the engine never gave, drew no card.
    expect(cards(shown)).toMatchObject([
      { kind: "approval", status: "open", prompt: "Connect mini-2 again", ownerOnly: true },
    ]);
    const [up] = cards(shown);
    const allow = { turnId: up!.turnId, requestId: up!.id, answer: { optionId: "allow_once" } };
    expect(await send(device, "command", "request.answer", allow)).toMatchObject({
      ok: false,
      reason: "not allowed",
    });
    expect(await send(e.peer, "command", "request.answer", allow)).toMatchObject({ ok: true });
    expect(await requestOf(app)).toMatchObject({ action: "connect-again", computer: "home-1" });
    app.socket.close();
    await app.closed;
    expect(replies(await e.ended(2)).slice(-2)).toEqual([
      COMPUTERS_WORDS.listAgain,
      "Clawtrate on Studio closed before it answered, so it isn't known whether that happened.",
    ]);
  });

  it("#3873: an unmarked paired device is never asked, whatever it says", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const { device } = await e.pairDevice();
    expect(await send(device, "call", "connection.understands", { computers: true })).toMatchObject(
      {
        value: { computers: false },
      },
    );
    await e.say(LIST);
    expect(replies(await e.ended(1))).toEqual([
      "The computer list in Clawtrate on Studio is unavailable.",
    ]);
    expect(askedEver(device)).toBe(false);
  });

  it("#3873: only the owner's own words ask; a paired device's message asks no app", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    const { device } = await e.pairDevice();
    await e.say(LIST, device);
    expect(replies(await e.ended(1))).toEqual([
      "Only the owner can ask for this. If that's you, use Clawtrate on Studio, or mark this device as yours there.",
    ]);
    expect(askedEver(app)).toBe(false);
  });

  it("#9081: on Linux with no way to mark a device, the bot and the device get the same answer", async () => {
    const e = await engineWith(
      { [LIST]: [tool("list", "list_computers")] },
      "full",
      undefined,
      "linux",
    );
    const { device } = await e.pairDevice();
    device.send({ t: "follow", stream: "shell" });
    expect((await until(device, (frame) => frame.t === "shell")).noDeviceMark).toBeUndefined();
    e.peer.socket.close();
    await e.peer.closed;
    await until(device, (frame) => frame.t === "shell" && frame.noDeviceMark === true);
    await e.say(LIST, device);
    expect(replies(await snapshotWhen(device, e.taskId, turnsEnded(1)))).toEqual([
      "Only the owner can ask for this, from a device marked as theirs. No device can be marked as yours on Studio yet.",
    ]);
    const guide = e.instructions.at(-1);
    expect(guide).toContain("No device can be marked as the owner's on this computer yet.");
    expect(guide).toContain("Never show a code in the chat or ask for one there.");
    expect(guide).not.toContain("This is mine");
  });

  it("#4146: with no app open on the engine's computer, the refusal says where this device gets a code", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const { device } = await e.pairDevice();
    await e.say(LIST, device);
    expect(replies(await e.ended(1))).toEqual([
      "Only the owner can ask for this, from a device marked as theirs. If that's you, open Clawtrate on your own computer, go to Settings › Computers, choose Studio and press Mark as yours.",
    ]);
  });

  it("#4146: a routine of the owner's, with nobody there, is refused both tools and told to ask the person", async () => {
    const both = [
      tool("list", "list_computers"),
      tool("again", "connect_computer_again", { computer: "c0123456789ab" }),
    ];
    const e = await engineWith({ [LIST]: both });
    const app = await carrier(e.engine.port);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: e.botId, name: "Morning", text: LIST, schedule };
    const checkInId = madeBy(await send(e.peer, "command", "checkin.create", routine));
    expect(await send(e.peer, "command", "checkin.run", { checkInId })).toMatchObject({ ok: true });
    // Its run has a task of its own.
    const ran = async (): Promise<string> => {
      for (;;) {
        const other = ((await shellOf(e.peer)).tasks as Frame[]).find(({ id }) => id !== e.taskId);
        if (other !== undefined) return String(other.id);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const refused =
      "This run didn't begin with a message from the person, so it can't do this. Tell the person what you'd do and ask them.";
    const shown = await snapshotWhen(e.peer, await ran(), turnsEnded(1));
    expect(replies(shown)).toEqual([refused, refused]);
    expect(askedEver(app)).toBe(false);
  });

  it("#3873: a closed app leaves the list unavailable and its late answer is ignored", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(app);
    app.socket.close();
    await app.closed;
    expect(replies(await e.ended(1))).toEqual(["Clawtrate on Studio closed before it answered."]);
    // The same app, back on a new connection, can't answer what the old one was asked.
    const back = await carrier(e.engine.port);
    const late = await send(back, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed: [] },
    });
    expect(late).toMatchObject({ ok: false, reason: "not allowed" });
  });

  it("#3873: the newest connection of the same app receives the request and only it can answer once", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const previous = await carrier(e.engine.port);
    const newest = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(newest);
    const answer = { requestId: request.requestId, answer: { listed: [] } };
    expect(await send(previous, "call", "computers.answer", answer)).toMatchObject({ ok: false });
    expect(await send(newest, "call", "computers.answer", answer)).toMatchObject({ ok: true });
    expect(await send(newest, "call", "computers.answer", answer)).toMatchObject({ ok: false });
    expect(replies(await e.ended(1))).toEqual([COMPUTERS_WORDS.none("Studio")]);
    expect(newest.texts.filter((text) => text.includes('"computers.request"'))).toHaveLength(1);
    expect(askedEver(previous)).toBe(false);
  });

  it("#3873: an answer with anything the engine doesn't take reads as not known, and none of it reaches the bot", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(app);
    const listed = [
      { id: "home-1", name: "mini-2", kind: "ssh", connected: false, host: "mini-2.example" },
    ];
    await send(app, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed },
    });
    const said = replies(await e.ended(1));
    expect(said).toEqual([COMPUTERS_WORDS.listGone("Studio")]);
    expect(JSON.stringify(said)).not.toContain("mini-2.example");
  });

  /** The app on the engine's computer, and a laptop of the owner's, marked as theirs; both carry. */
  async function twoApps(e: Awaited<ReturnType<typeof engineWith>>) {
    const here = await carrier(e.engine.port);
    const { device: laptop, id } = await e.pairDevice();
    await markOwn(e.peer, laptop, id);
    expect(await send(laptop, "call", "connection.understands", { computers: true })).toMatchObject(
      {
        value: { computers: true },
      },
    );
    return { here, laptop };
  }

  it("#3873: a message from a device the owner marked asks, and reaches that device's own app", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const { here, laptop } = await twoApps(e);
    await e.say(LIST, laptop);
    const request = await requestOf(laptop);
    await send(laptop, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed: [] },
    });
    expect(replies(await e.ended(1))).toEqual([COMPUTERS_WORDS.none("Laptop")]);
    expect(askedEver(here)).toBe(false);
  });

  it("#3873: with two apps, a list asks the one its message was written on, each way, and names that Mac", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const { here, laptop } = await twoApps(e);
    const listed = (name: string) => [{ id: "home-1", name, kind: "ssh", connected: true }];
    // Written on the laptop: the laptop's list, never the other Mac's.
    await e.say(LIST, laptop);
    const fromLaptop = await requestOf(laptop);
    await send(laptop, "call", "computers.answer", {
      requestId: fromLaptop.requestId,
      answer: { listed: listed("pi") },
    });
    expect(replies(await e.ended(1)).at(-1)).toMatch(
      /^The computers in Clawtrate on Laptop:\n- pi /u,
    );
    expect(askedEver(here)).toBe(false);
    // Written on the engine's own computer: its list, never the laptop's.
    await e.say(LIST);
    const fromHere = await requestOf(here);
    await send(here, "call", "computers.answer", {
      requestId: fromHere.requestId,
      answer: { listed: listed("mini-2") },
    });
    expect(replies(await e.ended(2)).at(-1)).toMatch(
      /^The computers in Clawtrate on Studio:\n- mini-2 /u,
    );
    expect(laptop.texts.filter((text) => text.includes('"computers.request"'))).toHaveLength(1);
  });

  it("#3873: a new task's first message counts for the app it was written on too", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const { here, laptop } = await twoApps(e);
    const first = await send(laptop, "command", "task.create", { botId: e.botId, text: LIST });
    expect(first).toMatchObject({ ok: true });
    const request = await requestOf(laptop);
    await send(laptop, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed: [] },
    });
    const shown = await snapshotWhen(e.peer, madeBy(first), turnsEnded(1));
    expect(replies(shown)).toEqual([COMPUTERS_WORDS.none("Laptop")]);
    expect(askedEver(here)).toBe(false);
  });

  it("#3873: one word from an unmarked device in the owner's turn refuses, and no app is asked", async () => {
    const ASK = "Ask me first";
    const e = await engineWith({
      [ASK]: [tool("ask", "ask_question", { question: "Now?" }), tool("list", "list_computers")],
    });
    const app = await carrier(e.engine.port);
    const { device } = await e.pairDevice();
    await e.say(ASK);
    const open = (shown: Frame) =>
      (shown.requests as Frame[]).find((request) => request.status === "open");
    const waiting = open(
      await snapshotWhen(e.peer, e.taskId, (shown) => open(shown) !== undefined),
    )!;
    // The device's word joins the running turn before the bot calls the tool.
    expect(await e.say("And this", device)).toMatchObject({ ok: true });
    await snapshotWhen(e.peer, e.taskId, (shown) =>
      (shown.messages as Frame[]).some(
        (each) => each.text === "And this" && each.status === "steered",
      ),
    );
    const answer = { turnId: waiting.turnId, requestId: waiting.id, answer: { text: "Yes" } };
    expect(await send(e.peer, "command", "request.answer", answer)).toMatchObject({ ok: true });
    expect(replies(await e.ended(1)).at(-1)).toBe(
      "Only the owner can ask for this. If that's you, use Clawtrate on Studio, or mark this device as yours there.",
    );
    expect(askedEver(app)).toBe(false);
  });
});

describe("#3873: a bot gives one of the person's computers a name", () => {
  const OWN = { name: "mini-2", called: null };
  const OFFICE = { name: "Office", called: "Office" };
  const SAID = "Ada renamed mini-2 to Office.";
  const TOLD = `${SAID} The task shows a line saying so, and the person can undo it.`;
  const HOME = { id: "home-1", name: "mini-2", kind: "ssh", connected: true };

  const answers = async (app: Peer, answer: Frame) => {
    const request = await requestOf(app);
    const taken = await send(app, "call", "computers.answer", {
      requestId: request.requestId,
      answer,
    });
    expect(taken).toMatchObject({ ok: true });
    return request;
  };
  /** Ada, who has listed the computers of an app and is told next to rename one. */
  async function listed(
    permissions = "full",
    actions: string[] | null = ACTIONS,
    before?: Parameters<typeof engineWith>[2],
  ) {
    const plays: Record<string, ScriptStep[]> = { [LIST]: [tool("list", "list_computers")] };
    const e = await engineWith(plays, permissions, before);
    const app = await carrier(e.engine.port, actions);
    await e.say(LIST);
    await answers(app, { listed: [HOME] });
    const [said] = replies(await e.ended(1)) as string[];
    const computer = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    const renames = (name: string) => [tool(`to-${name}`, "rename_computer", { computer, name })];
    plays[RENAME] = renames("Office");
    return { ...e, app, plays, renames };
  }
  const lines = (shown: Frame) =>
    (shown.messages as Frame[]).filter((each) => each.change !== undefined);
  const lineOf = async (e: { peer: Peer; taskId: string }) =>
    lines(await snapshotWhen(e.peer, e.taskId, (each) => lines(each).length > 0)).at(-1)!;
  const undo = (peer: Peer, line: Frame) =>
    send(peer, "command", "setting.undo", { changeId: (line.change as Frame).changeId });

  it("#3873: at once, by the app that listed it, with a line whose Undo has that app put the old name back", async () => {
    const e = await listed();
    await e.say(RENAME);
    const asked = await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    expect(asked).toEqual({
      ...{ t: "computers.request", requestId: asked.requestId },
      ...{ action: "rename", computer: "home-1", name: "Office" },
    });
    expect(replies(await e.ended(2)).at(-1)).toBe(TOLD);
    const line = await lineOf(e);
    expect(line).toMatchObject({ role: "system", text: SAID, change: { undone: false } });

    const undoing = undo(e.peer, line);
    expect(await answers(e.app, { renamed: { from: OFFICE, to: OWN } })).toMatchObject({
      ...{ action: "rename", computer: "home-1", name: null, was: "Office" },
    });
    expect(await undoing).toMatchObject({ ok: true });
    expect((await lineOf(e)).change).toMatchObject({
      ...{ undone: true, undoneText: "Office is called mini-2 again." },
    });
    // A second press asks no app.
    const before = e.app.texts.length;
    expect(await undo(e.peer, line)).toMatchObject({ reason: "There is nothing to undo." });
    expect(e.app.texts.slice(before).join()).not.toContain("computers.request");
  });

  it("#3873: Undo is refused once the name was changed again, in Computers or by a bot", async () => {
    const e = await listed();
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const first = await lineOf(e);
    const undoing = undo(e.peer, first);
    await answers(e.app, { refused: "changed" });
    const refused = await undoing;
    expect(refused).toMatchObject({
      ...{ ok: false, reason: "That was changed again since, so it was left as it is." },
    });
    expect(refused).not.toHaveProperty("kind");
    expect((await lineOf(e)).change).toMatchObject({ undone: false });

    e.plays[RENAME] = e.renames("Den");
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OFFICE, to: { name: "Den", called: "Den" } } });
    await e.ended(3);
    const [older, newer] = lines(await snapshotWhen(e.peer, e.taskId, (s) => lines(s).length > 1));
    expect((older!.change as Frame).replacedBy).toBe((newer!.change as Frame).changeId);
    // No app is asked for the older one: its command answers.
    expect(await undo(e.peer, first)).toMatchObject({
      ...{ ok: false, reason: "That was changed again since, so it was left as it is." },
    });
  });

  it("#3873: Undo distinguishes a lost answer from a closed app and can be pressed again in both cases", async () => {
    const e = await listed();
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const line = await lineOf(e);
    const cut = undo(e.peer, line);
    await requestOf(e.app);
    e.app.socket.close();
    expect(await cut).toMatchObject({
      ...{ ok: false, kind: "undo-unknown" },
      reason: "Clawtrate on Studio didn't answer, so the name may already have changed back.",
    });
    expect(await undo(e.peer, line)).toMatchObject({
      ...{ ok: false, kind: "undo-unfinished" },
      reason: "Clawtrate on Studio is unavailable for this change.",
    });
    // Open again, the same app on a new connection: the Undo it made already is done.
    const back = await carrier(e.engine.port);
    const undoing = undo(e.peer, line);
    await answers(back, { renamed: { from: OWN, to: OWN } });
    expect(await undoing).toMatchObject({ ok: true });
    expect((await lineOf(e)).change).toMatchObject({ undone: true });
  });

  it("#3873: Undo of a computer removed since says so, also when it was added again", async () => {
    const e = await listed();
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const undoing = undo(e.peer, await lineOf(e));
    // Added again it has another id, so the app doesn't list the one the line is of.
    await answers(e.app, { refused: "not-found" });
    const refused = await undoing;
    expect(refused).toMatchObject({
      ok: false,
      reason: "That computer is no longer in Clawtrate on Studio, so there's nothing to undo.",
    });
    expect(refused).not.toHaveProperty("kind");
  });

  it("#3873: Undo stops once the app that renamed the computer is no longer paired", async () => {
    const plays: Record<string, ScriptStep[]> = { [LIST]: [tool("list", "list_computers")] };
    const e = await engineWith(plays);
    const { device: laptop, id } = await e.pairDevice();
    await markOwn(e.peer, laptop, id);
    await send(laptop, "call", "connection.understands", {
      ...{ computers: true, computerActions: ACTIONS },
    });
    await e.say(LIST, laptop);
    await answers(laptop, { listed: [HOME] });
    const [said] = replies(await e.ended(1)) as string[];
    const computer = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    plays[RENAME] = [tool("rename", "rename_computer", { computer, name: "Office" })];
    await e.say(RENAME, laptop);
    await answers(laptop, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const line = await lineOf(e);
    expect(await send(e.peer, "call", "device.revoke", { deviceId: id })).toMatchObject({
      ok: true,
    });
    const refused = await undo(e.peer, line);
    expect(refused).toMatchObject({
      ok: false,
      reason: "The app that renamed it isn't paired here any more.",
    });
    expect(refused).not.toHaveProperty("kind");
  });

  it("#3873: Undo marks its line also when the one who pressed it left before the app answered", async () => {
    const e = await listed();
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const line = await lineOf(e);
    const presser = await owner(e.engine.port);
    const { changeId } = line.change as Frame;
    presser.send({ t: "command", id: "left", kind: "setting.undo", payload: { changeId } });
    const { requestId } = await requestOf(e.app);
    presser.socket.close();
    await once(presser.socket, "close");
    const answer = { renamed: { from: OFFICE, to: OWN } };
    await send(e.app, "call", "computers.answer", { requestId, answer });
    expect((await lineOf(e)).change).toMatchObject({
      ...{ undone: true, undoneText: "Office is called mini-2 again." },
    });
  });

  it("#3873: with a team, only the owner undoes a rename: a Manager's Undo, and another Owner's, asks no app", async () => {
    const tokens: string[] = [];
    const e = await listed("full", ACTIONS, (record, db) => {
      for (const person of ["kit", "noor"])
        tokens.push(addDevice(record, db, person, ["read", "operate", "manage"]));
      addPerson(db, "kit", "manager");
      addPerson(db, "noor", "owner");
    });
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const line = await lineOf(e);
    const before = e.app.texts.length;
    for (const credential of tokens) {
      const by = await connect(e.engine.port);
      by.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await by.next()).toMatchObject({ t: "welcome" });
      expect(await undo(by, line)).toMatchObject({
        ...{ ok: false, reason: "Only the owner can do this." },
      });
    }
    expect(e.app.texts.slice(before).join()).not.toContain("computers.request");
    expect((await lineOf(e)).change).toMatchObject({ undone: false });
  });

  it("#3873: a rename the app made after the run was stopped has its line all the same", async () => {
    const e = await listed();
    await e.say(RENAME);
    const request = await requestOf(e.app);
    const { turns } = await snapshotWhen(e.peer, e.taskId, (each) =>
      (each.turns as Frame[]).some((turn) => turn.status === "running"),
    );
    const running = (turns as Frame[]).find((turn) => turn.status === "running")!;
    const stop = await send(e.peer, "command", "turn.stop", { turnId: running.id });
    expect(stop).toMatchObject({ ok: true });
    const answer = { renamed: { from: OWN, to: OFFICE } };
    expect(
      await send(e.app, "call", "computers.answer", { requestId: request.requestId, answer }),
    ).toMatchObject({ ok: true });
    expect(await lineOf(e)).toMatchObject({ text: SAID });
  });

  it("#3873: an app that names no actions is from before renames: it is sent none, and the bot says to update it", async () => {
    const e = await listed("full", null);
    await e.say(RENAME);
    expect(replies(await e.ended(2)).at(-1)).toBe(withUpdate(e));
    expect(e.app.texts.some((text) => text.includes('"rename"'))).toBe(false);
    expect(lines(await e.ended(2))).toEqual([]);
  });

  it("#3873: what the app didn't do is said, with no line", async () => {
    const e = await listed();
    const outcomes: [Frame, string][] = [
      [
        { outcome: "not-saved", name: "mini-2" },
        "Clawtrate on Studio couldn't save the new name. It is still called mini-2.",
      ],
      [
        { renamed: { from: OFFICE, to: OFFICE } },
        "It is called Office already. Nothing was changed.",
      ],
      [{ refused: "busy" }, COMPUTERS_WORDS.busy("Studio")],
      [{ refused: "not-found" }, COMPUTERS_WORDS.notFound],
      [{ renamed: { from: OWN, to: { ...OFFICE, host: "x" } } }, COMPUTERS_WORDS.gone("Studio")],
    ];
    for (const [n, [answer, said]] of outcomes.entries()) {
      await e.say(RENAME);
      await answers(e.app, answer);
      expect(replies(await e.ended(n + 2)).at(-1)).toBe(said);
    }
    expect(lines(await e.ended(1))).toEqual([]);
  });

  it("#3873: a bot that asks first has a card with both names, which only the owner allows, and a bad name gets none", async () => {
    const e = await listed("ask");
    e.plays[RENAME] = [...e.renames("two\nlines"), ...e.renames("Office")];
    const { device } = await e.pairDevice();
    await e.say(RENAME);
    const cards = (shown: Frame) => shown.requests as Frame[];
    const shown = await snapshotWhen(e.peer, e.taskId, (each) => cards(each).length > 0);
    expect(cards(shown)).toMatchObject([
      { kind: "approval", status: "open", prompt: "Rename mini-2 to Office", ownerOnly: true },
    ]);
    const [up] = cards(shown);
    const allow = { turnId: up!.turnId, requestId: up!.id, answer: { optionId: "allow_once" } };
    expect(await send(device, "command", "request.answer", allow)).toMatchObject({ ok: false });
    expect(await send(e.peer, "command", "request.answer", allow)).toMatchObject({ ok: true });
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    expect(replies(await e.ended(2)).slice(-2)).toEqual([COMPUTERS_WORDS.badName, TOLD]);
  });

  it("#3873: a paired device's words rename nothing, and no client says itself that a name was put back", async () => {
    const e = await listed();
    const { device } = await e.pairDevice();
    await e.say(RENAME, device);
    expect(replies(await e.ended(2)).at(-1)).toBe(COMPUTERS_WORDS.notTheOwner("Studio", true));
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(3);
    const { changeId } = (await lineOf(e)).change as Frame;
    const forged = send(e.peer, "command", "setting.undo", { changeId, putBack: true });
    await answers(e.app, { outcome: "not-saved", name: "Office" });
    expect(await forged).toMatchObject({
      ...{ ok: false, reason: "The name couldn't be saved. Try again." },
    });
    const told = { botId: e.botId, taskId: e.taskId, app: "local", computer: "home-1" };
    expect(
      await send(e.peer, "command", "computer.renamed.bot", { ...told, from: OWN, to: OFFICE }),
    ).toMatchObject({ ok: false, reason: "unknown command" });
  });
});

describe("#3873: a bot adds one of the person's computers", () => {
  const SAID = "Ada added mini-2. It's connected and has 3 bots.";
  const ADDED = { added: { name: "mini-2", connected: true, bots: 3 } };
  const FOUND = { found: { name: "mini-2", address: "box.example" } };
  const CARD =
    "Add mini-2 to your computers\nClawtrate connects to it over SSH, and installs itself there if it isn't yet.\nAddress: box.example";
  const GOES_ON = "mini-2 is still being added. How it ends will show here.";
  /** Words of the owner's that ask for something else, and never name a computer. */
  const READ = "Do what my notes say";
  /** Ada, with an app of the owner's open, who adds mini-2 when she is told to. */
  async function told(permissions = "full", actions: string[] | null = ACTIONS) {
    const plays: Record<string, ScriptStep[]> = {
      [ADD]: [tool("add", "add_computer", { computer: "mini-2" })],
      [READ]: [tool("read", "add_computer", { computer: "mini-2" })],
    };
    const e = await engineWith(plays, permissions);
    const app = await carrier(e.engine.port, actions);
    return { ...e, app, plays };
  }
  const answers = async (app: Peer, answer: Frame) => {
    const request = await requestOf(app);
    const taken = await send(app, "call", "computers.answer", {
      requestId: request.requestId,
      answer,
    });
    expect(taken).toMatchObject({ ok: true });
    return request;
  };
  const lines = (shown: Frame) =>
    (shown.messages as Frame[]).filter((each) => each.role === "system").map((each) => each.text);
  const requests = (peer: Peer) =>
    peer.texts.filter((text) => text.includes('"computers.request"')).length;
  const cards = (shown: Frame) => shown.requests as Frame[];
  /** The card up in the task, and what answers it with `optionId`. */
  const cardUp = async (e: { peer: Peer; taskId: string }) => {
    const open = (shown: Frame) => cards(shown).find((each) => each.status === "open");
    const shown = await snapshotWhen(e.peer, e.taskId, (each) => open(each) !== undefined);
    const card = open(shown)!;
    const answer = (optionId: string, by: Peer = e.peer) =>
      send(by, "command", "request.answer", {
        ...{ turnId: card.turnId, requestId: card.id, answer: { optionId } },
      });
    return { card, answer };
  };

  it("#3873: at once, by the app beside the engine, with one line of what it saw and no Undo", async () => {
    const e = await told();
    await e.say(ADD);
    const asked = await answers(e.app, ADDED);
    expect(asked).toEqual({
      ...{ t: "computers.request", requestId: asked.requestId, action: "add", found: "mini-2" },
    });
    const shown = await e.ended(1);
    expect(replies(shown)).toEqual([`${SAID} The task shows a line saying so.`]);
    expect(lines(shown)).toEqual([SAID]);
    expect((shown.messages as Frame[]).some((each) => each.change !== undefined)).toBe(false);
    expect(requests(e.app)).toBe(1);
  });

  it("#3873: what stopped it is told to the bot, with no line", async () => {
    const e = await told();
    const outcomes: [Frame, string][] = [
      [
        { outcome: "already", name: "mini-2" },
        "mini-2 is in Computers already. Nothing was changed.",
      ],
      [
        { outcome: "needs-person", name: "mini-2" },
        "mini-2 wasn't added. It asks for something only the person can give, such as a password or a check of its key. They can add it in Clawtrate on Studio, under Settings › Computers.",
      ],
      [
        { outcome: "needs-person", name: "mini-2", installed: true },
        "Clawtrate is installed there, but mini-2 wasn't added. It asks for something only the person can give, such as a password or a check of its key. They can add it in Clawtrate on Studio, under Settings › Computers.",
      ],
      [
        { outcome: "not-added", name: "mini-2", step: "reach" },
        "mini-2 wasn't added. Connecting to it over SSH didn't work. Clawtrate on Studio shows more when the person adds it there, under Settings › Computers.",
      ],
      [
        { outcome: "not-added", name: "mini-2", step: "app" },
        "mini-2 wasn't added. Something went wrong in Clawtrate. Clawtrate on Studio shows more when the person adds it there, under Settings › Computers.",
      ],
      [
        { refused: "not-found" },
        "That isn't one of the computers found on Studio. Call list_computers for the ones that can be added.",
      ],
      [{ refused: "busy" }, COMPUTERS_WORDS.busy("Studio")],
      [{ added: { ...ADDED.added, host: "x" } }, COMPUTERS_WORDS.gone("Studio")],
    ];
    for (const [n, [answer, said]] of outcomes.entries()) {
      await e.say(ADD);
      await answers(e.app, answer);
      expect(replies(await e.ended(n + 1)).at(-1)).toBe(said);
    }
    expect(lines(await e.ended(outcomes.length))).toEqual([]);
  });

  /** Ada's add, stopped by the person while the app is at it. */
  async function stopped() {
    const e = await told();
    await e.say(ADD);
    const { requestId } = await requestOf(e.app);
    const running = (shown: Frame) =>
      (shown.turns as Frame[]).find((turn) => turn.status === "running");
    const shown = await snapshotWhen(e.peer, e.taskId, (each) => running(each) !== undefined);
    const stop = await send(e.peer, "command", "turn.stop", { turnId: running(shown)!.id });
    expect(stop).toMatchObject({ ok: true });
    // At once: that it goes on. Nothing says how it went before it has.
    const goesOn = (each: Frame) => lines(each).includes(GOES_ON);
    const stoppedNow = (each: Frame) => goesOn(each) && turnsEnded(1)(each);
    const over = await snapshotWhen(e.peer, e.taskId, stoppedNow);
    expect(lines(over)).toEqual([GOES_ON]);
    expect(JSON.stringify(replies(over))).not.toContain("added");
    /** The task's lines once the first one has gone. */
    const line = async () => lines(await snapshotWhen(e.peer, e.taskId, (each) => !goesOn(each)));
    const answer = (value: Frame) =>
      send(e.app, "call", "computers.answer", { requestId, answer: value });
    return { ...e, line, answer };
  }

  it("#3873: a Stop ends the call, not the add: a line says it goes on, and the one that says it is added takes its place", async () => {
    const e = await stopped();
    expect(await e.answer(ADDED)).toMatchObject({ ok: true });
    expect(await e.line()).toEqual([SAID]);
    expect(requests(e.app)).toBe(1);
  });

  it.each([
    [
      { outcome: "not-added", name: "mini-2", step: "install" },
      "mini-2 wasn't added. Clawtrate couldn't be installed there.",
    ],
    [
      { outcome: "needs-person", name: "mini-2" },
      "mini-2 wasn't added. It asks for something only you can give, such as a password or a check of its key. Add it in Settings › Computers.",
    ],
    [
      { outcome: "needs-person", name: "mini-2", installed: true },
      "Clawtrate is installed there, but mini-2 wasn't added. It asks for something only you can give, such as a password or a check of its key. Add it in Settings › Computers.",
    ],
    [{ refused: "not-found" }, "mini-2 wasn't added."],
  ])(
    "#3873: an add that ends after a Stop with nothing added has one plain line: %j",
    async (answer, said) => {
      const e = await stopped();
      expect(await e.answer(answer)).toMatchObject({ ok: true });
      expect(await e.line()).toEqual([said]);
    },
  );

  it("#3873: an app that goes after a Stop leaves it unknown, and the line says where to look", async () => {
    const e = await stopped();
    e.app.socket.close();
    expect(await e.line()).toEqual([
      "Clawtrate on Studio didn't say whether mini-2 was added. Look in Settings › Computers.",
    ]);
  });

  it("#3873: an engine that starts with an add left going on says it isn't known, where that line was", async () => {
    let taskId = "";
    const e = await engineWith({}, "full", (record) => {
      taskId = taskIdOf(createTask(record));
      const payload = { botId: "bot-1", taskId, name: "mini-2" };
      record.commit({ id: "goes-on-1", kind: "computer.add.goes-on.bot", payload, at: 3000 });
      expect(record.view((state) => state.computersGoingOn())).toMatchObject([
        { taskId, text: GOES_ON },
      ]);
    });
    expect(lines(await snapshotWhen(e.peer, taskId, () => true))).toEqual([
      "Clawtrate on Studio didn't say whether mini-2 was added. Look in Settings › Computers.",
    ]);
  });

  it("#3873: an app that goes before it answers leaves the bot to look, and nothing is sent again", async () => {
    const e = await told();
    await e.say(ADD);
    await requestOf(e.app);
    e.app.socket.close();
    expect(replies(await e.ended(1))).toEqual([COMPUTERS_WORDS.gone("Studio")]);
    const back = await carrier(e.engine.port);
    expect(askedEver(back)).toBe(false);
    expect(lines(await e.ended(1))).toEqual([]);
  });

  it("#3873: a bot that asks first has a card with the computer's name and address from the app's list, which only the owner allows; one that can't go has none", async () => {
    const e = await told("ask");
    e.plays[ADD] = [
      tool("bad", "add_computer", { computer: "two\nlines" }),
      tool("add", "add_computer", { computer: "mini-2" }),
    ];
    const { device } = await e.pairDevice();
    await e.say(ADD);
    // The app says what it is, before anyone is asked.
    expect(await answers(e.app, FOUND)).toMatchObject({ action: "find", found: "mini-2" });
    const { card, answer } = await cardUp(e);
    expect(card).toMatchObject({ kind: "approval", prompt: CARD, ownerOnly: true });
    expect(await answer("allow_once", device)).toMatchObject({ ok: false });
    expect(requests(e.app)).toBe(1);
    expect(await answer("allow_once")).toMatchObject({ ok: true });
    // The yes is for that address, which the app checks again.
    const asked = await answers(e.app, ADDED);
    expect(asked).toMatchObject({ action: "add", found: "mini-2", address: "box.example" });
    const shown = await e.ended(1);
    expect(lines(shown)).toEqual([SAID]);
    expect(cards(shown)).toHaveLength(1);

    e.app.socket.close();
    await e.app.closed;
    e.plays[ADD] = [tool("later", "add_computer", { computer: "mini-2" })];
    await e.say(ADD);
    const after = await e.ended(2);
    expect(replies(after).at(-1)).toBe("Clawtrate on Studio is unavailable for this change.");
    expect(cards(after)).toHaveLength(1);
  });

  it("#3873: a computer's name the bot only read adds nothing without the owner's own yes, whatever the bot's settings", async () => {
    const e = await told("full");
    await e.say(READ);
    expect(await answers(e.app, FOUND)).toMatchObject({ action: "find" });
    const first = await cardUp(e);
    expect(first.card).toMatchObject({ prompt: CARD, ownerOnly: true });
    expect(await first.answer("decline")).toMatchObject({ ok: true });
    expect(replies(await e.ended(1))).toEqual([DECLINED]);
    expect(requests(e.app)).toBe(1);

    // Allowed, it is added; one whose address changed while the card was up isn't.
    for (const [n, [answered, said]] of (
      [
        [{ refused: "changed" }, CHANGED],
        [ADDED, `${SAID} The task shows a line saying so.`],
      ] as const
    ).entries()) {
      await e.say(READ);
      await answers(e.app, FOUND);
      expect(await (await cardUp(e)).answer("allow_once")).toMatchObject({ ok: true });
      expect(await answers(e.app, answered)).toMatchObject({ address: "box.example" });
      expect(replies(await e.ended(n + 2)).at(-1)).toBe(said);
    }
  });

  it("#3873: the owner's own devices are sent the card's address; any other device is sent the card without it", async () => {
    const e = await told("full");
    const [{ device: laptop, id }, { device: other }] = [
      await e.pairDevice(),
      await e.pairDevice(),
    ];
    await markOwn(e.peer, laptop, id);
    for (const each of [laptop, other]) {
      each.send({ t: "follow", stream: "shell" });
      each.send({ t: "follow", stream: "task", taskId: e.taskId });
      await until(each, (frame) => frame.t === "task.snapshot");
    }
    await e.say(READ);
    await answers(e.app, FOUND);
    const opened = ({ t, events }: Frame) =>
      t === "task.events" && (events as Frame[]).some(({ kind }) => kind === "request.changed");
    const promptOf = async (by: Peer) =>
      ((await until(by, opened)).events as { kind: string; payload: Frame }[]).find(
        ({ kind }) => kind === "request.changed",
      )!.payload;
    expect(await promptOf(laptop)).toMatchObject({ prompt: CARD });
    expect(await promptOf(other)).toMatchObject({ prompt: CARD.split("\nAddress")[0] });
    expect((await cardUp(e)).card.prompt).toBe(CARD);
    // Opened again, as it opens and once answered.
    const card = (by: Peer) => snapshotWhen(by, e.taskId, (shown) => cards(shown).length > 0);
    expect(cards(await card(laptop))[0]!.prompt).toBe(CARD);
    expect(cards(await card(other))[0]!.prompt).toBe(CARD.split("\nAddress")[0]);
    await (await cardUp(e)).answer("decline");
    await e.ended(1);
    await card(other);
    expect(other.texts.join("\n")).not.toContain("box.example");
  });

  it("#3873: the bot has the computer's name and is never told its address", async () => {
    const e = await told("full");
    const LATER = "What did you ask me?";
    e.plays[LATER] = [tool("read", "read_task"), tool("brief", "start_brief")];
    const outcomes = [ADDED, { refused: "changed" }, { outcome: "needs-person", name: "mini-2" }];
    for (const [n, answer] of outcomes.entries()) {
      await e.say(READ);
      await answers(e.app, FOUND);
      const up = await cardUp(e);
      // A task of its own reads the open card's words too.
      const { botId } = e;
      const other = madeBy(await send(e.peer, "command", "task.create", { botId, title: "Later" }));
      await send(e.peer, "command", "message.send", { taskId: other, text: LATER });
      const read = replies(await snapshotWhen(e.peer, other, turnsEnded(1)));
      expect(JSON.stringify(read)).not.toContain("box.example");
      await up.answer("allow_once");
      await answers(e.app, answer);
      await e.ended(n + 1);
    }
    await e.say(LATER);
    const said = JSON.stringify(replies(await e.ended(outcomes.length + 1)));
    expect(said).toContain("mini-2");
    expect(said).not.toContain("box.example");
    expect(e.given.join("\n")).not.toContain("box.example");
  });

  it("#3873: a notification of the card says neither the computer nor its address", () => {
    const payload = { kind: "approval", status: "open", prompt: CARD, address: "box.example" };
    const event = { kind: "request.changed", payload } as unknown as Parameters<typeof briefOf>[0];
    const state = {} as Parameters<typeof briefOf>[1];
    expect(briefOf(event, state, "approval")).toBe("Needs your approval.");
  });

  it("#3873: nobody is asked about a computer the app can't add", async () => {
    const e = await told("full");
    const outcomes: [Frame, string][] = [
      [
        { outcome: "already", name: "mini-2" },
        "mini-2 is in Computers already. Nothing was changed.",
      ],
      [{ refused: "not-found" }, COMPUTERS_WORDS.notFoundThere("Studio")],
      [{ refused: "busy" }, COMPUTERS_WORDS.busy("Studio")],
      // Another computer's address is never put on this one's card.
      [{ found: { name: "pi", address: "pi.example" } }, COMPUTERS_WORDS.listGone("Studio")],
    ];
    for (const [n, [answer, said]] of outcomes.entries()) {
      await e.say(READ);
      await answers(e.app, answer);
      const shown = await e.ended(n + 1);
      expect(replies(shown).at(-1)).toBe(said);
      expect(cards(shown)).toEqual([]);
    }
  });

  it("#3873: the owner's words name a computer only by its whole name", () => {
    for (const words of ["Add my mini-2", "add MINI-2.", "“mini-2”, please", "mini-2"])
      expect(isNamedIn(words, "mini-2"), words).toBe(true);
    for (const words of ["Add mini-20", "Add my mini", "Add mini-2.example", "Add old-mini-2", ""])
      expect(isNamedIn(words, "mini-2"), words).toBe(false);
    expect(isNamedIn("Add boxxy", "box.y")).toBe(false);
  });

  it("#3873: an app that names no add, from before it, is sent none, and the bot says to update it", async () => {
    for (const actions of [null, ["list", "connect-again", "rename"]]) {
      const e = await told("full", actions);
      await e.say(ADD);
      expect(replies(await e.ended(1))).toEqual([withUpdate(e)]);
      expect(askedEver(e.app)).toBe(false);
    }
  });

  it("#3873: a paired device's words add nothing, and no client writes the line itself", async () => {
    const e = await told();
    const { device } = await e.pairDevice();
    await e.say(ADD, device);
    expect(replies(await e.ended(1))).toEqual([COMPUTERS_WORDS.notTheOwner("Studio", true)]);
    expect(askedEver(e.app)).toBe(false);
    const forged = { botId: e.botId, taskId: e.taskId, text: SAID };
    for (const kind of ["computer.add.ended.bot", "computer.add.goes-on.bot", "computer.adds.left"])
      expect(await send(e.peer, "command", kind, forged), kind).toMatchObject({
        ...{ ok: false, reason: "unknown command" },
      });
  });

  it("#3873: the line says only what the app saw", () => {
    const said = (added: Parameters<typeof COMPUTER_ADD_WORDS.said>[1]) =>
      COMPUTER_ADD_WORDS.said("Ada", added);
    const name = "mini-2";
    expect(said({ name, connected: true, bots: 0 })).toBe(
      "Ada added mini-2. It's connected and has no bots yet.",
    );
    expect(said({ name, connected: true, bots: 1 })).toBe(
      "Ada added mini-2. It's connected and has 1 bot.",
    );
    expect(said({ name, connected: true })).toBe("Ada added mini-2. It's connected.");
    expect(said({ name, connected: false })).toBe(
      "Ada added mini-2. It isn't connected right now.",
    );
  });
});

describe("#3873: a bot removes one of the person's computers", () => {
  const REMOVE = "Remove my mini-2";
  const OVER_SSH = { removal: { name: "mini-2", kind: "ssh" } };
  const WITH_CODE = { removal: { name: "mini-2", kind: "code" } };
  const REMOVED = { removed: { name: "mini-2", kind: "ssh" } };
  const SAID = "Ada removed Clawtrate from mini-2.";
  const GOES_ON = "mini-2 is still being removed. How it ends will show here.";
  const CARD = [
    "Remove Clawtrate from mini-2",
    "Clawtrate and its bots stop there, including any bot that's working. The bots and their files stay on mini-2.",
    "This can't be undone, but adding mini-2 again brings its bots back.",
  ];

  const answers = async (app: Peer, answer: Frame) => {
    const request = await requestOf(app);
    const { requestId } = request;
    const taken = await send(app, "call", "computers.answer", { requestId, answer });
    expect(taken).toMatchObject({ ok: true });
    return request;
  };
  const lines = (shown: Frame) =>
    (shown.messages as Frame[]).filter((each) => each.role === "system").map((each) => each.text);
  const cards = (shown: Frame) => shown.requests as Frame[];
  const actions = (peer: Peer) =>
    peer.texts
      .map((text) => JSON.parse(text) as Frame)
      .filter(({ t }) => t === "computers.request")
      .map(({ action }) => action);

  /** Ada, who has listed the computers of `by`'s app and removes mini-2 when she is told to. */
  async function listed(carries: string[] | null = ACTIONS) {
    const plays: Record<string, ScriptStep[]> = { [LIST]: [tool("list", "list_computers")] };
    const e = await engineWith(plays);
    const app = await carrier(e.engine.port, carries);
    await e.say(LIST);
    const mini = { id: "home-1", name: "mini-2", kind: "ssh", connected: true };
    await answers(app, { listed: [mini] });
    const [said] = replies(await e.ended(1)) as string[];
    const computer = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    plays[REMOVE] = [tool("remove", "remove_computer", { computer })];
    const answerCard = async (optionId: string, by: Peer = e.peer) => {
      const open = (shown: Frame) => cards(shown).find((each) => each.status === "open");
      const shown = await snapshotWhen(e.peer, e.taskId, (each) => open(each) !== undefined);
      const card = open(shown)!;
      const answer = { turnId: card.turnId, requestId: card.id, answer: { optionId } };
      return { card, said: await send(by, "command", "request.answer", answer) };
    };
    return { ...e, app, plays, answerCard };
  }

  it("#3873: always after the owner's own card, with the app's facts on it, then a line and no Undo", async () => {
    const e = await listed();
    const { device } = await e.pairDevice();
    await e.say(REMOVE);
    const looked = await answers(e.app, OVER_SSH);
    expect(looked).toEqual({
      ...{ t: "computers.request", requestId: looked.requestId },
      ...{ action: "removal", computer: "home-1" },
    });
    const by = await e.answerCard("allow_once", device);
    expect(by.said).toMatchObject({ ok: false });
    expect(by.card).toMatchObject({
      ...{ kind: "approval", prompt: CARD.join("\n"), ownerOnly: true },
      options: [{ id: "allow_once" }, { id: "decline" }],
    });
    // Nothing is removed before the yes.
    expect(actions(e.app)).toEqual(["list", "removal"]);
    expect((await e.answerCard("allow_once")).said).toMatchObject({ ok: true });
    const asked = await answers(e.app, REMOVED);
    expect(asked).toEqual({
      ...{ t: "computers.request", requestId: asked.requestId },
      ...{ action: "remove", computer: "home-1", kind: "ssh" },
    });
    const shown = await e.ended(2);
    expect(replies(shown).at(-1)).toBe(
      `${SAID} The task shows a line saying so. It can't be undone.`,
    );
    expect(lines(shown)).toEqual([SAID]);
    expect((shown.messages as Frame[]).some((each) => each.change !== undefined)).toBe(false);
    expect(cards(shown)).toHaveLength(1);
  });

  it("#3873: one added with a code only leaves the list, and the card and the line say its bots keep working", async () => {
    const e = await listed();
    await e.say(REMOVE);
    await answers(e.app, WITH_CODE);
    expect((await e.answerCard("allow_once")).card.prompt).toBe(
      "Take mini-2 off your computers\nIts bots keep working there. Clawtrate on Studio no longer shows them.\nThis can't be undone, but you can add mini-2 again with a new code.",
    );
    expect(await answers(e.app, { removed: WITH_CODE.removal })).toMatchObject({ kind: "code" });
    expect(lines(await e.ended(2))).toEqual([
      "Ada took mini-2 off your computers. Its bots keep working.",
    ]);
  });

  it("#3873: the card says a computer's own name under one the person gave it, and that the app shows it now", () => {
    const removal = { name: "Office", kind: "ssh", ownName: "mini-2", shown: true } as const;
    expect(COMPUTERS_WORDS.removeCard(removal, "Studio").split("\n")).toEqual([
      "Remove Clawtrate from Office",
      "Its own name is mini-2.",
      "Clawtrate and its bots stop there, including any bot that's working. The bots and their files stay on Office.",
      "Clawtrate on Studio is showing Office now, and leaves it.",
      "This can't be undone, but adding Office again brings its bots back.",
    ]);
  });

  const ONLY = "Take it off my list anyway";
  const ONLY_HERE = "Ada took mini-2 off your computers. Clawtrate stays on it.";
  const FAILED = { removal: { ...OVER_SSH.removal, failed: "reach" } };
  /** The same, told to only take it off the list too. */
  async function onlyHere(carries?: string[]) {
    const e = await listed(carries);
    const [step] = e.plays[REMOVE]!;
    const input = { ...(step as { input: Frame }).input, only_here: true };
    e.plays[ONLY] = [tool("only", "remove_computer", input)];
    return e;
  }

  it("#3873: once a removal failed there, it is only taken off the list, after a card that says Clawtrate stays on it", async () => {
    const e = await onlyHere();
    await e.say(ONLY);
    const looked = await answers(e.app, FAILED);
    expect(looked).toEqual({
      ...{ t: "computers.request", requestId: looked.requestId },
      ...{ action: "removal", computer: "home-1", here: true },
    });
    const { card } = await e.answerCard("allow_once");
    expect(card).toMatchObject({
      ...{ kind: "approval", ownerOnly: true },
      options: [{ id: "allow_once" }, { id: "decline" }],
    });
    expect(String(card.prompt).split("\n")).toEqual([
      "Only remove mini-2 from Studio",
      "Clawtrate stays on mini-2. To remove it from there later, add mini-2 again over SSH.",
      "This can't be undone.",
    ]);
    const asked = await answers(e.app, REMOVED);
    expect(asked).toEqual({
      ...{ t: "computers.request", requestId: asked.requestId },
      ...{ action: "forget", computer: "home-1" },
    });
    const shown = await e.ended(2);
    expect(replies(shown).at(-1)).toBe(
      `${ONLY_HERE} The task shows a line saying so. It can't be undone.`,
    );
    expect(lines(shown)).toEqual([ONLY_HERE]);
    expect((shown.messages as Frame[]).some((each) => each.change !== undefined)).toBe(false);
  });

  it("#3873: when that removal got no answer, the card and the line say Clawtrate may still be on it", async () => {
    const e = await onlyHere();
    await e.say(ONLY);
    await answers(e.app, { removal: { ...OVER_SSH.removal, failed: "unknown" } });
    const { card } = await e.answerCard("allow_once");
    expect(String(card.prompt).split("\n")).toEqual([
      "Only remove mini-2 from Studio",
      "Clawtrate may still be on mini-2. To remove it from there later, add mini-2 again over SSH.",
      "This can't be undone.",
    ]);
    await answers(e.app, REMOVED);
    expect(lines(await e.ended(2))).toEqual([
      "Ada took mini-2 off your computers. Clawtrate may still be on it.",
    ]);
  });

  it("#3873: with no removal that failed there it is refused with no card, whatever the bot says of it", async () => {
    const e = await onlyHere();
    await e.say(ONLY);
    await answers(e.app, OVER_SSH);
    const shown = await e.ended(2);
    expect(replies(shown).at(-1)).toBe(
      "mini-2 can be taken off the list alone only after removing Clawtrate from it has failed. " +
        "Nothing was changed.",
    );
    expect(cards(shown)).toEqual([]);
    expect(actions(e.app)).toEqual(["list", "removal"]);
  });

  it("#3873: one added with a code is taken off the list as its own removal does it", async () => {
    const e = await onlyHere();
    await e.say(ONLY);
    await answers(e.app, WITH_CODE);
    const { card } = await e.answerCard("allow_once");
    expect(card.prompt).toBe(
      COMPUTERS_WORDS.removeCard({ name: "mini-2", kind: "code" }, "Studio"),
    );
    expect(await answers(e.app, { removed: WITH_CODE.removal })).toMatchObject({
      action: "remove",
    });
    expect(lines(await e.ended(2))).toEqual([
      "Ada took mini-2 off your computers. Its bots keep working.",
    ]);
  });

  it("#3873: declined, no longer offered or not saved, the list keeps it, and the bot isn't told to try that again", async () => {
    const e = await onlyHere();
    await e.say(ONLY);
    await answers(e.app, FAILED);
    await e.answerCard("decline");
    expect(replies(await e.ended(2)).at(-1)).toBe(DECLINED);
    const unsaved = COMPUTER_REMOVE_WORDS.notRemoved("mini-2", "code", "list");
    for (const [n, [answer, said, left]] of (
      [
        [{ refused: "changed" }, CHANGED, []],
        [{ outcome: "not-removed", name: "mini-2", stop: "list" }, unsaved, [unsaved]],
      ] as const
    ).entries()) {
      await e.say(ONLY);
      await answers(e.app, FAILED);
      await e.answerCard("allow_once");
      await answers(e.app, answer);
      const shown = await e.ended(n + 3);
      expect(replies(shown).at(-1)).toBe(said);
      expect(lines(shown)).toEqual(left);
    }
  });

  it("#3873: an app that can't take one off alone is an older one, and still removes one added with a code", async () => {
    const e = await onlyHere(HERE_ACTIONS.filter((action) => action !== "forget"));
    await e.say(ONLY);
    // Asked as that app knows it.
    const looked = await answers(e.app, OVER_SSH);
    expect(looked).toEqual({
      ...{ t: "computers.request", requestId: looked.requestId },
      ...{ action: "removal", computer: "home-1" },
    });
    expect(replies(await e.ended(2)).at(-1)).toBe(withUpdate(e));
    await e.say(ONLY);
    await answers(e.app, WITH_CODE);
    await e.answerCard("allow_once");
    expect(await answers(e.app, { removed: WITH_CODE.removal })).toMatchObject({
      action: "remove",
    });
    expect(lines(await e.ended(3))).toEqual([
      "Ada took mini-2 off your computers. Its bots keep working.",
    ]);
    expect(actions(e.app)).toEqual(["list", "removal", "removal", "remove"]);
  });

  it("#3873: Don't allow removes nothing, and neither does a computer that is of the other kind by then", async () => {
    const e = await listed();
    await e.say(REMOVE);
    await answers(e.app, OVER_SSH);
    await e.answerCard("decline");
    expect(replies(await e.ended(2)).at(-1)).toBe(DECLINED);
    expect(actions(e.app)).toEqual(["list", "removal"]);
    await e.say(REMOVE);
    await answers(e.app, OVER_SSH);
    await e.answerCard("allow_once");
    await answers(e.app, { refused: "changed" });
    const shown = await e.ended(3);
    expect(replies(shown).at(-1)).toBe(CHANGED);
    expect(lines(shown)).toEqual([]);
  });

  it("#3873: nobody is asked about a computer the app can't remove", async () => {
    const e = await listed();
    const outcomes: [Frame, string][] = [
      [{ refused: "not-found" }, COMPUTERS_WORDS.notFound],
      [{ refused: "busy" }, COMPUTERS_WORDS.busy("Studio")],
      [{ removal: { ...OVER_SSH.removal, host: "x" } }, COMPUTERS_WORDS.listGone("Studio")],
      // Its card would read the same as another's.
      [
        { removal: { ...OVER_SSH.removal, alike: true } },
        "Several of your computers are called mini-2. Remove the one you mean in Settings › Computers.",
      ],
    ];
    for (const [n, [answer, said]] of outcomes.entries()) {
      await e.say(REMOVE);
      await answers(e.app, answer);
      const shown = await e.ended(n + 2);
      expect(replies(shown).at(-1)).toBe(said);
      expect(cards(shown)).toEqual([]);
    }
  });

  const STOPS: [string, string][] = [
    ["reach", "Couldn't reach mini-2 to remove Clawtrate. Try again in Settings › Computers."],
    [
      "there",
      "Clawtrate couldn't be removed from mini-2. It's still installed there. Try again in Settings › Computers.",
    ],
    [
      "half",
      "Clawtrate was stopped on mini-2 but couldn't be deleted. Its bots aren't running. Try again in Settings › Computers.",
    ],
    [
      "list",
      "Clawtrate was removed from mini-2, but mini-2 is still on your list of computers. Try again in Settings › Computers.",
    ],
    [
      "unknown",
      "It isn't known whether Clawtrate was removed from mini-2. Look in Settings › Computers.",
    ],
  ];

  it("#3873: one that didn't finish says where it stopped, to the bot and on a line", async () => {
    const e = await listed();
    for (const [n, [stop, said]] of STOPS.entries()) {
      await e.say(REMOVE);
      await answers(e.app, OVER_SSH);
      await e.answerCard("allow_once");
      await answers(e.app, { outcome: "not-removed", name: "mini-2", stop });
      const shown = await e.ended(n + 2);
      // Its page then offers to only take it off the list, but where only that couldn't be saved.
      expect(replies(shown).at(-1)).toBe(
        stop === "list" ? said : COMPUTERS_WORDS.offersOnlyHere(said),
      );
      expect(lines(shown).at(-1)).toBe(said);
    }
    expect(COMPUTER_REMOVE_WORDS.notRemoved("mini-2", "code", "list")).toBe(
      "The list couldn't be saved, so mini-2 is still on your list of computers. Try again in Settings › Computers.",
    );
    expect(COMPUTER_REMOVE_WORDS.notRemoved("mini-2", "code", "unknown")).toBe(
      "It isn't known whether mini-2 was taken off your computers. Look in Settings › Computers.",
    );
  });

  it.each([
    ["the app removed it", REMOVED, SAID],
    ["it stopped", { outcome: "not-removed", name: "mini-2", stop: "reach" }, STOPS[0]![1]],
    ["it never began", { refused: "busy" }, "mini-2 wasn't removed."],
    [
      "the app went",
      null,
      "Clawtrate on Studio didn't say whether mini-2 was removed. Look in Settings › Computers.",
    ],
  ] as const)(
    "#3873: a Stop ends the call, not the removal: a line says it goes on, then how it ended, where %s",
    async (_, answer, said) => {
      const e = await listed();
      await e.say(REMOVE);
      await answers(e.app, OVER_SSH);
      const { card } = await e.answerCard("allow_once");
      const { requestId } = await requestOf(e.app);
      const stop = await send(e.peer, "command", "turn.stop", { turnId: card.turnId });
      expect(stop).toMatchObject({ ok: true });
      const goesOn = (each: Frame) => lines(each).includes(GOES_ON);
      expect(lines(await snapshotWhen(e.peer, e.taskId, goesOn))).toEqual([GOES_ON]);
      if (answer === null) e.app.socket.close();
      else await send(e.app, "call", "computers.answer", { requestId, answer });
      const over = await snapshotWhen(e.peer, e.taskId, (each) => !goesOn(each));
      expect(lines(over)).toEqual([said]);
    },
  );

  it("#3873: an engine that starts with a removal left going on says it isn't known, where that line was", async () => {
    let taskId = "";
    const e = await engineWith({}, "full", (record) => {
      taskId = taskIdOf(createTask(record));
      const payload = { botId: "bot-1", taskId, name: "mini-2" };
      record.commit({ id: "goes-on-1", kind: "computer.remove.goes-on.bot", payload, at: 3000 });
    });
    expect(lines(await snapshotWhen(e.peer, taskId, () => true))).toEqual([
      "Clawtrate on Studio didn't say whether mini-2 was removed. Look in Settings › Computers.",
    ]);
  });

  it("#3873: an app from before it is sent none", async () => {
    const older = await listed(["list", "connect-again", "rename", "find", "add"]);
    await older.say(REMOVE);
    expect(replies(await older.ended(2)).at(-1)).toBe(withUpdate(older));
    expect(actions(older.app)).toEqual(["list"]);
  });

  it("#3873: a paired device's words remove nothing, an unknown id asks no app, and no client writes the line", async () => {
    const e = await listed();
    const { device } = await e.pairDevice();
    await e.say(REMOVE, device);
    expect(replies(await e.ended(2)).at(-1)).toBe(COMPUTERS_WORDS.notTheOwner("Studio", true));
    e.plays[REMOVE] = [tool("own", "remove_computer", { computer: "home-1" })];
    await e.say(REMOVE);
    expect(replies(await e.ended(3)).at(-1)).toBe(COMPUTERS_WORDS.listAgain);
    expect(actions(e.app)).toEqual(["list"]);
    const forged = { botId: e.botId, taskId: e.taskId, text: SAID, name: "mini-2" };
    for (const kind of ["computer.remove.ended.bot", "computer.remove.goes-on.bot"])
      expect(await send(e.peer, "command", kind, forged), kind).toMatchObject({
        ...{ ok: false, reason: "unknown command" },
      });
  });
});

describe("#3873: a change to the computers an app on another computer asks the person about", () => {
  const ADD_PI = "Add my pi";
  const REMOVE = "Remove my mini-2";
  const lines = (shown: Frame) =>
    (shown.messages as Frame[]).filter((each) => each.role === "system").map((each) => each.text);
  const requests = (peer: Peer) =>
    peer.texts
      .map((text) => JSON.parse(text) as Frame)
      .filter(({ t }) => t === "computers.request")
      .map(({ t: _, requestId: __, ...asked }) => asked);
  const answer = async (app: Peer, value: Frame, at?: Frame) => {
    const { requestId } = at ?? (await requestOf(app));
    const said = await send(app, "call", "computers.answer", { requestId, answer: value });
    expect(said).toMatchObject({ ok: true });
  };

  /** Ada on Studio, whose owner uses Clawtrate on Laptop, a device marked as theirs. */
  async function told(carries: string[] = ACTIONS, permissions = "full") {
    const plays: Record<string, ScriptStep[]> = {
      [ADD_PI]: [tool("add", "add_computer", { computer: "pi" })],
      [REMOVE]: [tool("remove", "remove_computer", { computer: "mini-2" })],
      [LIST]: [tool("list", "list_computers")],
    };
    const e = await engineWith(plays, permissions);
    const { device: app, id } = await e.pairDevice();
    await markOwn(e.peer, app, id);
    const says = { computers: true, computerActions: carries };
    expect(await send(app, "call", "connection.understands", says)).toMatchObject({ ok: true });
    return { ...e, app, plays, id };
  }

  it.each([
    [ADD_PI, "ask-add", "pi", "Ada added pi.", ""],
    [
      REMOVE,
      "ask-remove",
      "mini-2",
      "Ada removed mini-2 from your computers.",
      " It can't be undone.",
    ],
  ] as const)(
    "#3873: %s: only the name goes to that app, no card is shown here, and a line says it was done",
    async (words, action, found, said, more) => {
      // Also for a bot that asks before changes: the person is asked once, there.
      const e = await told(ACTIONS, "ask");
      await e.say(words, e.app);
      await answer(e.app, { asked: "done" });
      const shown = await e.ended(1);
      expect(requests(e.app)).toEqual([{ action, found }]);
      expect(replies(shown)).toEqual([`${said} The task shows a line saying so.${more}`]);
      expect(lines(shown)).toEqual([said]);
      expect(shown.requests).toEqual([]);
    },
  );

  it("#3873: taking one off the list alone is asked of no app elsewhere, and the bot says where the person does it", async () => {
    const e = await told();
    e.plays[REMOVE] = [tool("only", "remove_computer", { computer: "mini-2", only_here: true })];
    await e.say(REMOVE, e.app);
    expect(replies(await e.ended(1))).toEqual([
      "The person does this in Clawtrate on the computer they use it on: Settings › Computers, " +
        "mini-2, Remove. If that fails, it offers to only remove it from the computer they use " +
        "Clawtrate on.",
    ]);
    expect(requests(e.app)).toEqual([]);
  });

  it("#3873: every other end is said in plain words, and only what was allowed leaves a line", async () => {
    const e = await told();
    const NOT_ADDED = "pi wasn't added. Clawtrate on Laptop said why.";
    const NOT_FINISHED = "Removing mini-2 didn't finish. Clawtrate on Laptop said why.";
    const ends: [string, Frame, string, string[]][] = [
      [ADD_PI, { asked: "declined" }, "This wasn't allowed. Nothing was done.", []],
      [ADD_PI, { asked: "not-done" }, NOT_ADDED, [NOT_ADDED]],
      [REMOVE, { asked: "not-done" }, NOT_FINISHED, [NOT_FINISHED]],
      [
        ADD_PI,
        { refused: "not-found" },
        "Clawtrate on Laptop finds no computer called pi that it can add. It may be on their list already.",
        [],
      ],
      [
        REMOVE,
        { refused: "not-found" },
        "Clawtrate on Laptop has no computer called mini-2 to remove, or more than one.",
        [],
      ],
      [
        ADD_PI,
        { refused: "asking" },
        "Clawtrate on Laptop is already asking about a computer.",
        [],
      ],
      [
        ADD_PI,
        { refused: "too-soon" },
        "Clawtrate on Laptop takes one request a minute. Try again in a minute.",
        [],
      ],
      [ADD_PI, { refused: "busy" }, COMPUTERS_WORDS.busy("Laptop"), []],
      // Anything more than the one word is no answer.
      [ADD_PI, { asked: "done", address: "pi.example" }, COMPUTERS_WORDS.gone("Laptop"), []],
    ];
    const allLines: string[] = [];
    for (const [n, [words, value, said, line]] of ends.entries()) {
      await e.say(words, e.app);
      await answer(e.app, value);
      const shown = await e.ended(n + 1);
      expect(replies(shown).at(-1)).toBe(said);
      allLines.push(...line);
      expect(lines(shown)).toEqual(allLines);
    }
  });

  it("#3873: a Stop takes the question away; what was allowed by then is said on a line once it ended", async () => {
    for (const [value, said] of [
      [{ asked: "declined" }, []],
      [{ asked: "done" }, ["Ada added pi."]],
      [{ asked: "not-done" }, ["pi wasn't added. Clawtrate on Laptop said why."]],
    ] as [Frame, string[]][]) {
      const e = await told();
      await e.say(ADD_PI, e.app);
      const asked = await requestOf(e.app);
      const [turn] = (await snapshotWhen(e.peer, e.taskId, () => true)).turns as Frame[];
      await send(e.peer, "command", "turn.stop", { turnId: turn!.id });
      const withdrawn = await requestOf(e.app);
      expect(withdrawn).toEqual({
        ...{ t: "computers.request", requestId: asked.requestId, action: "withdraw" },
      });
      await e.ended(1);
      await answer(e.app, value, asked);
      const shown = await snapshotWhen(
        e.peer,
        e.taskId,
        (each) => lines(each).length >= said.length,
      );
      expect(lines(shown)).toEqual(said);
    }
  });

  it("#3873: a computer it listed is named to that app by its own id and as it called it, and an id that has gone asks nothing", async () => {
    const e = await told();
    await e.say(LIST, e.app);
    const mini = { id: "home-1", name: "Office", kind: "ssh", connected: true };
    await answer(e.app, { listed: [mini] });
    const [said] = replies(await e.ended(1)) as string[];
    const computer = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    e.plays[REMOVE] = [tool("remove", "remove_computer", { computer })];
    await e.say(REMOVE, e.app);
    await answer(e.app, { asked: "done" });
    expect(replies(await e.ended(2)).at(-1)).toContain("Ada removed Office from your computers.");
    for (const [n, gone] of ["c0123456789ab", " c0123456789ab "].entries()) {
      e.plays[REMOVE] = [tool(`gone-${n}`, "remove_computer", { computer: gone })];
      await e.say(REMOVE, e.app);
      expect(replies(await e.ended(3 + n)).at(-1)).toBe(COMPUTERS_WORDS.listAgain);
    }
    expect(requests(e.app)).toEqual([
      { action: "list" },
      { action: "ask-remove", found: "Office", computer: "home-1" },
    ]);
  });

  it("#3873: a computer with a long name is named whole to that app, and cut where it is shown", async () => {
    const e = await told();
    const name = `build-${"x".repeat(80)}.example`;
    const cut = name.slice(0, COMPUTER_NAME_CHARS);
    await e.say(LIST, e.app);
    await answer(e.app, { listed: [{ id: "home-1", name, kind: "ssh", connected: true }] });
    const [said] = replies(await e.ended(1)) as string[];
    expect(said).toContain(cut);
    expect(said).not.toContain(name);
    const computer = /id (c[0-9a-f]{12})/u.exec(said!)![1]!;
    e.plays[REMOVE] = [tool("remove", "remove_computer", { computer })];
    await e.say(REMOVE, e.app);
    await answer(e.app, { asked: "done" });
    expect(lines(await e.ended(2))).toEqual([`Ada removed ${cut} from your computers.`]);
    expect(requests(e.app).at(-1)).toEqual({
      ...{ action: "ask-remove", found: name, computer: "home-1" },
    });
  });

  it("#3873: a computer's whole name may be as long as the app lets it be", () => {
    expect(WHOLE_NAME_CHARS).toBe(MAX_SSH_NAME_CHARS);
  });

  it("#3873: an app from before it is sent nothing and is told to update, and another's words ask nobody", async () => {
    const older = await told(HERE_ACTIONS);
    for (const [n, words] of [ADD_PI, REMOVE].entries()) {
      await older.say(words, older.app);
      expect(replies(await older.ended(n + 1)).at(-1)).toBe(withUpdate(older, older.id, "Laptop"));
    }
    const e = await told();
    const { device } = await e.pairDevice();
    await e.say(ADD_PI, device);
    expect(replies(await e.ended(1)).at(-1)).toBe(COMPUTERS_WORDS.notTheOwner("Studio", false));
    for (const { app } of [older, e]) expect(askedEver(app)).toBe(false);
  });
});

describe("#3873: the engine's requests to the owner's apps", () => {
  /** A carrier the test drives: what it was sent, and whether it may carry now. */
  const stand = (local: boolean, name: string, from = local ? THIS_COMPUTER : name) => {
    const sent: ComputerRequest[] = [];
    const carrier: ComputerCarrier & { sent: ComputerRequest[]; ok: boolean } = {
      local,
      from,
      sent,
      ok: true,
      eligible: () => carrier.ok,
      carries: () => true,
      name: () => name,
      send: (request) => sent.push(request),
    };
    return carrier;
  };

  it("#8807: a closed app leaves no list or add request on a different computer with the same name", async () => {
    const requests = createComputerRequests();
    const here = stand(true, "Studio");
    const other = stand(false, "Studio", "second");
    requests.join(here);
    const leave = requests.join(other);
    const words = ["message"];
    requests.heard(words, other.from);
    leave();
    const signal = new AbortController().signal;
    const list = requests.ask("list", undefined, signal, words);
    const add = requests.add("office", words);
    expect(here.sent).toEqual([]);
    expect(await list).toEqual({ kind: "no-app", mac: undefined });
    expect(await add).toEqual({ kind: "no-app", mac: undefined });
  });

  it("#3873: with no app, a request is refused at once and nothing waits", async () => {
    const requests = createComputerRequests();
    const outcome = await requests.ask("list", undefined, new AbortController().signal);
    expect(outcome).toEqual({ kind: "no-app", mac: undefined });
  });

  it("#3873: an answer is taken only while its app may still carry; from one that no longer may, it reads as gone", async () => {
    const requests = createComputerRequests();
    const app = stand(true, "Studio");
    requests.join(app);
    requests.heard(["local-message"], app.from);
    const asking = requests.ask("list", undefined, new AbortController().signal, ["local-message"]);
    app.ok = false;
    const { requestId } = app.sent[0]!;
    expect(requests.answer(app, requestId, { listed: [] })).toBe(false);
    expect(await asking).toEqual({ kind: "gone", mac: "Studio" });
    // It was asked once: allowed again, the same answer comes too late.
    app.ok = true;
    expect(requests.answer(app, requestId, { listed: [] })).toBe(false);
  });

  it("#3873: an id the engine gave is kept within its bound, and goes when its app goes", async () => {
    const requests = createComputerRequests();
    const app = stand(true, "Studio");
    const leave = requests.join(app);
    /** One list of 64 computers the app gives new ids each round; the engine's ids for them. */
    const list = async (round: number) => {
      requests.heard(["local-message"], app.from);
      const listing = requests.ask("list", undefined, new AbortController().signal, [
        "local-message",
      ]);
      const listed = Array.from({ length: 64 }, (_, n) => ({
        id: `home-${round}-${n}`,
        name: `box-${n}`,
        kind: "ssh",
        connected: true,
      }));
      requests.answer(app, app.sent.at(-1)!.requestId, { listed });
      const outcome = (await listing) as { answer: { listed: { id: string }[] } };
      return outcome.answer.listed.map((each) => each.id);
    };
    const first = await list(0);
    for (let round = 1; round * 64 <= MAX_KEPT_IDS; round++) await list(round);
    // The oldest went once more than the bound were given.
    expect(await requests.ask("connect-again", first[0], new AbortController().signal)).toEqual({
      kind: "unknown-id",
    });
    const last = await list(9);
    const again = requests.ask("connect-again", last[0], new AbortController().signal);
    expect(app.sent.at(-1)).toMatchObject({ action: "connect-again", computer: "home-9-0" });
    leave();
    expect(await again).toEqual({ kind: "gone", mac: "Studio" });
    expect(await requests.ask("connect-again", last[0], new AbortController().signal)).toEqual({
      kind: "unknown-id",
    });
  });

  it("#3873: after a rename, an id's name is the new one, so the next card says it", async () => {
    const requests = createComputerRequests();
    const app = stand(true, "Studio");
    requests.join(app);
    requests.heard(["local-message"], app.from);
    const listing = requests.ask("list", undefined, new AbortController().signal, [
      "local-message",
    ]);
    const listed = [{ id: "home-1", name: "mini-2", kind: "ssh", connected: true }];
    requests.answer(app, app.sent.at(-1)!.requestId, { listed });
    const { answer } = (await listing) as { answer: { listed: { id: string }[] } };
    const { id } = answer.listed[0]!;
    expect(requests.placeOf(id)).toEqual({ app: THIS_COMPUTER, computer: "home-1" });
    const renaming = requests.rename(id, "Office");
    const renamed = {
      from: { name: "mini-2", called: null },
      to: { name: "Office", called: "Office" },
    };
    requests.answer(app, app.sent.at(-1)!.requestId, { renamed });
    expect(await renaming).toMatchObject({ kind: "answered" });
    expect(requests.nameOf(id)).toBe("Office");
  });

  it("#3873: an id's name is the one its app last gave, and only while that app may be asked", async () => {
    const requests = createComputerRequests();
    const app = stand(true, "Studio");
    const leave = requests.join(app);
    const list = async (name: string) => {
      requests.heard(["local-message"], app.from);
      const listing = requests.ask("list", undefined, new AbortController().signal, [
        "local-message",
      ]);
      const listed = [{ id: "home-1", name, kind: "ssh", connected: true }];
      requests.answer(app, app.sent.at(-1)!.requestId, { listed });
      return ((await listing) as { answer: { listed: { id: string }[] } }).answer.listed[0]!.id;
    };
    const id = await list("mini-2");
    expect(requests.nameOf(id)).toBe("mini-2");
    expect(await list("Office")).toBe(id);
    expect(requests.nameOf(id)).toBe("Office");
    expect(requests.nameOf("home-1")).toBeUndefined();
    app.ok = false;
    expect(requests.nameOf(id)).toBeUndefined();
    app.ok = true;
    leave();
    expect(requests.nameOf(id)).toBeUndefined();
  });

  it("#3873: a list asks the app the turn's newest word came from, never another app, and forgets the oldest past its bound", async () => {
    const requests = createComputerRequests();
    const here = stand(true, "Studio");
    const laptop = stand(false, "Laptop", "device-1");
    const desk = stand(false, "Desk", "device-2");
    for (const each of [desk, here, laptop]) requests.join(each);
    const asked = async (words?: string[]) => {
      const before = [here, laptop, desk].map((each) => each.sent.length);
      void requests.ask("list", undefined, new AbortController().signal, words);
      const now = [here, laptop, desk].map((each) => each.sent.length);
      return [here, laptop, desk].find((_, at) => now[at]! > before[at]!)?.name();
    };
    requests.heard(["m-1"], "device-1");
    requests.heard(["m-2"], THIS_COMPUTER);
    expect(await asked([])).toBeUndefined();
    expect(await asked()).toBeUndefined();
    expect(await asked(["m-1"])).toBe("Laptop");
    expect(await asked(["m-2", "m-1"])).toBe("Studio");
    // Neither missing history nor a disconnected app authorizes a different list.
    expect(await asked(["m-0", "m-1"])).toBeUndefined();
    expect(await asked(["m-0"])).toBeUndefined();
    laptop.ok = false;
    expect(await asked(["m-1"])).toBeUndefined();
    here.ok = false;
    laptop.ok = true;
    expect(await asked(["m-2"])).toBeUndefined();
    here.ok = true;
    requests.heard(
      Array.from({ length: MAX_HEARD - 2 }, (_, n) => `later-${n}`),
      "device-2",
    );
    expect(await asked(["m-1"])).toBe("Laptop");
    // One more, and m-1 goes with the bound: where it was written is no longer known.
    requests.heard(["one-more"], "device-2");
    expect(await asked(["m-1"])).toBeUndefined();
  });

  it("#3873: a refusal for someone else's words names the engine's computer, else the bot's", () => {
    expect(COMPUTERS_WORDS.notTheOwner(undefined, true)).toBe(
      "Only the owner can ask for this. If that's you, use Clawtrate on this bot's computer, or mark this device as yours there.",
    );
    expect(COMPUTERS_WORDS.notTheOwner(" ", false)).toBe(
      "Only the owner can ask for this, from a device marked as theirs. If that's you, open Clawtrate on your own computer, go to Settings › Computers, choose this bot's computer and press Mark as yours.",
    );
  });

  it("#3873: a computer that isn't back says only what is known of it", () => {
    const said = (answered: boolean, trying: boolean) =>
      COMPUTERS_WORDS.away("mini-2", answered, trying, "Studio");
    expect(said(false, true)).toBe("mini-2 didn't answer. Clawtrate on Studio keeps trying.");
    expect(said(false, false)).toBe("mini-2 didn't answer.");
    expect(said(true, true)).toBe(
      "mini-2 couldn't be connected again. Clawtrate on Studio keeps trying.",
    );
    expect(said(true, false)).toBe("mini-2 couldn't be connected again.");
    expect(COMPUTERS_WORDS.tooSoon("Studio")).toBe(
      "Clawtrate on Studio tried a computer a moment ago. Try again in a minute.",
    );
  });

  it("#3873: an answer's shape is checked: no other field, no address, nothing secret", () => {
    expect(checkedAnswer("list", { listed: [], token: "x" })).toBeUndefined();
    expect(
      checkedAnswer("connect-again", { outcome: "connected", name: "a", code: "1" }),
    ).toBeUndefined();
    expect(checkedAnswer("connect-again", { refused: "needs-card" })).toBeUndefined();
    expect(checkedAnswer("connect-again", { refused: "too-soon" })).toEqual({
      refused: "too-soon",
    });
    expect(checkedAnswer("connect-again", { refused: "busy", name: "mini-2" })).toBeUndefined();
    expect(checkedAnswer("list", { refused: "too-soon" })).toBeUndefined();
    const away = { outcome: "away", name: "mini-2", answered: false, trying: true };
    expect(checkedAnswer("connect-again", away)).toEqual(away);
    for (const wrong of [
      { ...away, trying: undefined },
      { ...away, answered: "no" },
      { ...away, why: "x" },
      { outcome: "away", name: "mini-2" },
      { outcome: "connected", name: "mini-2", trying: true },
    ])
      expect(checkedAnswer("connect-again", wrong), JSON.stringify(wrong)).toBeUndefined();
    const added = { added: { name: "mini-2", connected: true, bots: 3 } };
    expect(checkedAnswer("add", added)).toEqual(added);
    expect(checkedAnswer("add", { refused: "elsewhere" })).toEqual({ refused: "elsewhere" });
    for (const wrong of [
      { added: { ...added.added, bots: -1 } },
      { added: { ...added.added, bots: 1.5 } },
      { added: { ...added.added, address: "mini-2.example" } },
      { ...added, token: "x" },
      { outcome: "not-added", name: "mini-2" },
      { outcome: "not-added", name: "mini-2", step: "somewhere" },
      { outcome: "connected", name: "mini-2" },
      { refused: "too-soon" },
    ])
      expect(checkedAnswer("add", wrong), JSON.stringify(wrong)).toBeUndefined();
    const found = { found: { name: "mini-2", address: "box.example" } };
    expect(checkedAnswer("find", found)).toEqual(found);
    for (const wrong of [
      { found: { name: "mini-2" } },
      { found: { name: "mini-2", address: "" } },
      { found: { name: "mini-2", address: "box.example\nAllowed" } },
      { found: { ...found.found, user: "x" } },
      { outcome: "needs-person", name: "mini-2" },
      added,
    ])
      expect(checkedAnswer("find", wrong), JSON.stringify(wrong)).toBeUndefined();
    expect(checkedAnswer("add", found)).toBeUndefined();
    const needs = { outcome: "needs-person", name: "mini-2", installed: true };
    expect(checkedAnswer("add", needs)).toEqual(needs);
    expect(checkedAnswer("connect-again", needs)).toBeUndefined();
    expect(checkedAnswer("rename", added)).toBeUndefined();
    const removal = { name: "Office", kind: "ssh", ownName: "mini-2", shown: true };
    expect(checkedAnswer("removal", { removal })).toEqual({ removal });
    const alike = { ...removal, alike: true };
    expect(checkedAnswer("removal", { removal: alike })).toEqual({ removal: alike });
    const failed = { removal: { ...removal, failed: "unknown" } };
    expect(checkedAnswer("removal", failed)).toEqual(failed);
    const removed = { removed: { name: "mini-2", kind: "code" } };
    expect(checkedAnswer("remove", removed)).toEqual(removed);
    const unsaved = { outcome: "not-removed", name: "mini-2", stop: "list" };
    for (const answer of [removed, unsaved, { refused: "changed" }, { refused: "elsewhere" }])
      expect(checkedAnswer("forget", answer)).toEqual(answer);
    for (const [action, wrong] of [
      ["removal", { removal: { ...removal, shown: false } }],
      ["removal", { removal: { ...removal, alike: false } }],
      ["removal", { removal: { ...removal, failed: true } }],
      ["forget", { removal }],
      ["removal", { removal: { ...removal, kind: "here" } }],
      ["removal", { removal: { ...removal, ownName: "" } }],
      ["removal", { removal: { ...removal, address: "box.example" } }],
      ["removal", removed],
      ["remove", { removal }],
      ["remove", { removed: { ...removed.removed, address: "box.example" } }],
      ["remove", { outcome: "not-removed", name: "mini-2" }],
      ["remove", { outcome: "not-removed", name: "mini-2", stop: "somewhere" }],
      ["remove", { outcome: "not-added", name: "mini-2", step: "app" }],
    ] as const)
      expect(checkedAnswer(action, wrong), JSON.stringify(wrong)).toBeUndefined();
    expect(checkedAnswer("rename", { refused: "elsewhere" })).toBeUndefined();
    for (const asked of ["done", "declined", "not-done"])
      expect(checkedAnswer("ask-add", { asked })).toEqual({ asked });
    for (const [action, wrong] of [
      ["ask-add", { asked: "waiting" }],
      ["ask-add", { asked: "done", name: "pi" }],
      ["ask-add", added],
      ["ask-remove", removed],
      ["ask-remove", { refused: "changed" }],
      ["add", { asked: "done" }],
      ["remove", { refused: "asking" }],
    ] as const)
      expect(checkedAnswer(action, wrong), JSON.stringify(wrong)).toBeUndefined();
    expect(checkedAnswer("connect-again", { outcome: "needs-person", name: "mini-2" })).toEqual({
      outcome: "needs-person",
      name: "mini-2",
    });
  });
});
