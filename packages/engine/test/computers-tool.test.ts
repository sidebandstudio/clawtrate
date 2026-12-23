// A bot's change to the person's computers, carried out by their Mac app (#3873). Bots run on the
// scripted agent; the apps are sockets the test drives, and the engine's computer is a stand-in
// name. No computer, app or account here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  checkedAnswer,
  createComputerRequests,
  MAX_HEARD,
  MAX_KEPT_IDS,
  THIS_COMPUTER,
  type ComputerCarrier,
  type ComputerRequest,
} from "../src/computer-requests.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import { COMPUTERS_WORDS } from "../src/tools/computers.ts";
import { TOOLS } from "../src/tools/server.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import { connect, manualClock, markOwn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const LIST = "List my computers";
const AGAIN = "Connect mini-2 again";
const RENAME = "Call mini-2 Office";
/** What an app of this release says it carries. */
const ACTIONS = ["list", "connect-again", "rename"];
const platform = process.platform;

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
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    look: async () => SIGNED_IN,
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, capabilities }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          const played = Object.keys(plays).find((text) => turn.text.includes(text));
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
    ...{ engine, home, peer, botId, taskId, say, pairDevice },
    ended: (count: number) => snapshotWhen(peer, taskId, turnsEnded(count)),
  };
}

describe("#3873: a bot's tools for the person's computers, carried out by their Mac app", () => {
  it("#3873: both tools are offered with no app seen since the engine started, and a call says to open Clawtrate", async () => {
    expect(TOOLS.map((each) => each.name)).toEqual(
      expect.arrayContaining(["list_computers", "connect_computer_again"]),
    );
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    await e.say(LIST);
    expect(replies(await e.ended(1))).toEqual([
      "Open Clawtrate on your Mac to see your computers.",
    ]);
  });

  it("#3873: an older app of the owner's open on the engine's computer is told to update", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    // It follows the shell, as an app does, and never says it carries requests.
    const older = await owner(e.engine.port);
    older.send({ t: "follow", stream: "shell" });
    await until(older, (frame) => frame.t === "shell");
    await e.say(LIST);
    expect(replies(await e.ended(1))).toEqual([
      "Update Clawtrate on Studio to see your computers.",
    ]);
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
      /^The computers in Clawtrate on Studio:\n- mini-2 \(id c[0-9a-f]{12}\): not connected, added over SSH\nFound on that Mac and not added yet:\n- pi$/u,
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
      "Clawtrate on Studio closed before it answered, so it isn't known whether that happened. " +
        "Call list_computers before you try again.",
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
      "Open Clawtrate on your Mac to see your computers.",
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

  it("#3873: an app that goes before it answers a list is only asked again, and nothing it sends later is taken", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(app);
    app.socket.close();
    await app.closed;
    expect(replies(await e.ended(1))).toEqual([
      "Clawtrate on Studio closed before it answered. Try again.",
    ]);
    // The same app, back on a new connection, can't answer what the old one was asked.
    const back = await carrier(e.engine.port);
    const late = await send(back, "call", "computers.answer", {
      requestId: request.requestId,
      answer: { listed: [] },
    });
    expect(late).toMatchObject({ ok: false, reason: "not allowed" });
  });

  it("#3873: a request is answered once, only by the connection asked, and never sent again", async () => {
    const e = await engineWith({ [LIST]: [tool("list", "list_computers")] });
    const app = await carrier(e.engine.port);
    const other = await carrier(e.engine.port);
    await e.say(LIST);
    const request = await requestOf(app);
    const answer = { requestId: request.requestId, answer: { listed: [] } };
    expect(await send(other, "call", "computers.answer", answer)).toMatchObject({ ok: false });
    expect(await send(app, "call", "computers.answer", answer)).toMatchObject({ ok: true });
    expect(await send(app, "call", "computers.answer", answer)).toMatchObject({ ok: false });
    expect(replies(await e.ended(1))).toEqual([COMPUTERS_WORDS.none("Studio")]);
    expect(app.texts.filter((text) => text.includes('"computers.request"'))).toHaveLength(1);
    expect(askedEver(other)).toBe(false);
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

  it("#3873: with the app closed, or closing in the middle, Undo says so and may be pressed again", async () => {
    const e = await listed();
    await e.say(RENAME);
    await answers(e.app, { renamed: { from: OWN, to: OFFICE } });
    await e.ended(2);
    const line = await lineOf(e);
    const cut = undo(e.peer, line);
    await requestOf(e.app);
    e.app.socket.close();
    expect(await cut).toMatchObject({
      ...{ ok: false, kind: "undo-unfinished" },
      reason: "Clawtrate on Studio closed before it answered. Try again.",
    });
    expect(await undo(e.peer, line)).toMatchObject({
      ...{ ok: false, kind: "undo-unfinished" },
      reason: "Open Clawtrate on Studio to change this.",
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

  it("#3873: Undo says to rename it in Settings once the app that renamed it isn't paired any more", async () => {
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
      reason:
        "The app that renamed it isn't paired here any more. Rename it in Settings › Computers.",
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
    expect(replies(await e.ended(2)).at(-1)).toBe("Update Clawtrate on Studio to change this.");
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

  it("#3873: with no app, a request is refused at once and nothing waits", async () => {
    const requests = createComputerRequests();
    const outcome = await requests.ask("list", undefined, new AbortController().signal);
    expect(outcome).toEqual({ kind: "no-app", mac: undefined });
  });

  it("#3873: an answer is taken only while its app may still carry; from one that no longer may, it reads as gone", async () => {
    const requests = createComputerRequests();
    const app = stand(true, "Studio");
    requests.join(app);
    const asking = requests.ask("list", undefined, new AbortController().signal);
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
      const listing = requests.ask("list", undefined, new AbortController().signal);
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
    const listing = requests.ask("list", undefined, new AbortController().signal);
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
      const listing = requests.ask("list", undefined, new AbortController().signal);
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

  it("#3873: a list asks the app the turn's newest word came from, else this computer's, else the newest, and forgets the oldest past its bound", async () => {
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
    expect(await asked(["m-1"])).toBe("Laptop");
    expect(await asked(["m-2", "m-1"])).toBe("Studio");
    // A word it never heard, as after a restart: this computer's app.
    expect(await asked(["m-0", "m-1"])).toBe("Laptop");
    expect(await asked(["m-0"])).toBe("Studio");
    // The app it came from can't carry now: this computer's app; with neither, the newest.
    laptop.ok = false;
    expect(await asked(["m-1"])).toBe("Studio");
    here.ok = false;
    laptop.ok = true;
    expect(await asked(["m-2"])).toBe("Laptop");
    laptop.ok = false;
    expect(await asked(["m-2"])).toBe("Desk");
    laptop.ok = true;
    here.ok = true;
    requests.heard(
      Array.from({ length: MAX_HEARD - 2 }, (_, n) => `later-${n}`),
      "device-2",
    );
    expect(await asked(["m-1"])).toBe("Laptop");
    // One more, and m-1 goes with the bound: where it was written is no longer known.
    requests.heard(["one-more"], "device-2");
    expect(await asked(["m-1"])).toBe("Studio");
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
    expect(checkedAnswer("connect-again", { outcome: "needs-person", name: "mini-2" })).toEqual({
      outcome: "needs-person",
      name: "mini-2",
    });
  });
});
