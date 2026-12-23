// A bot's change to the person's computers, carried out by their Mac app (#3873). Bots run on the
// scripted agent; the apps are sockets the test drives, and the engine's computer is a stand-in
// name. No computer, app or account here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { join } from "node:path";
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
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { COMPUTERS_WORDS } from "../src/tools/computers.ts";
import { TOOLS } from "../src/tools/server.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { connect, manualClock, markOwn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const LIST = "List my computers";
const AGAIN = "Connect mini-2 again";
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
async function carrier(port: number) {
  const app = await owner(port);
  const said = await send(app, "call", "connection.understands", { computers: true });
  expect(said).toMatchObject({ ok: true, value: { computers: true } });
  return app;
}

/**
 * An engine on a computer called Studio with one bot, Ada, and her task. Each turn plays the
 * script `plays` names for its message's text.
 */
async function engineWith(plays: Record<string, ScriptStep[]>, permissions = "full") {
  const home = join(tempDir("computers-"), "h");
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
