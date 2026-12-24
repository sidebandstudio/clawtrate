// A bot's change to the settings the person's app keeps on its own device (#3873). Bots run on the
// scripted agent, and the apps are sockets the test drives. No device, app or person here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  APP_SETTING_WORDS,
  APP_SETTINGS,
  appValueOf,
  checkedAppAnswer,
  createAppRequests,
  type AppCarrier,
} from "../src/app-settings.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import { APP_SETTINGS_TOOL_WORDS as W } from "../src/tools/app-settings.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import { connect, manualClock, markOwn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const DARK = "Go dark";
const READ = "Which theme is this?";
const ALL = Object.keys(APP_SETTINGS);
const L = { value: "light", name: "Light" };
const D = { value: "dark", name: "Dark" };
const SAID = "Ada set Appearance to Dark on Studio.";

const SIGNED_IN: AgentLook = {
  found: true,
  signedIn: true,
  models: [{ id: "model-1", name: "Model 1", isDefault: true, efforts: [], fast: false }],
};
const tool = (id: string, name: string, input: Frame = {}): ScriptStep => ({
  ...{ type: "tool", id, tool: name, input, tell: true },
});
const goDark = tool("dark", "change_app_setting", { setting: "appearance", value: "dark" });

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const own = `a-${++ids}`;
  peer.send({ t, id: own, kind, payload });
  return until(peer, (frame) => frame.id === own && (frame.t === "result" || frame.t === "answer"));
}
const madeBy = (result: Frame) => (result.made as string[])[0]!;
const requestOf = (peer: Peer) => until(peer, (frame) => frame.t === "app-settings.request");
const askedEver = (peer: Peer) =>
  peer.texts.some((text) => text.includes('"app-settings.request"'));
const answers = async (peer: Peer, answer: Frame) => {
  const request = await requestOf(peer);
  const { requestId } = request;
  expect(await send(peer, "call", "app-settings.answer", { requestId, answer })).toMatchObject({
    ok: true,
  });
  return request;
};
/** Says that `peer`'s app changes `settings` of its own when asked. */
const carries = async (peer: Peer, settings = ALL) =>
  expect(
    await send(peer, "call", "connection.understands", { appSettings: settings }),
  ).toMatchObject({ ok: true, value: { appSettings: true } });

/** An engine on a computer called Studio with one bot, Ada; each turn plays `plays` by its text. */
async function engineWith(
  plays: Record<string, ScriptStep[]>,
  before?: (record: EngineRecord, db: DatabaseSync) => void,
) {
  const home = join(tempDir("app-settings-"), "h");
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
  /** What each turn waits for before it starts (`hold`). */
  let held: Promise<void> = Promise.resolve();
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    look: async () => SIGNED_IN,
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, capabilities }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        async startTurn(turn) {
          await held;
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
    // The owner removes someone from the team.
    people: true,
    control: { platform: process.platform },
  });
  onTestFinished(() => engine.close());
  const app = await owner(engine.port);
  const botId = madeBy(
    await send(app, "command", "bot.create", {
      ...{ name: "Ada", job: "Plans.", agent: "claude", permissions: "ask" },
    }),
  );
  for (let ready = false; !ready;) {
    app.send({ t: "follow", stream: "shell" });
    const shell = await until(app, (each) => each.t === "shell");
    app.send({ t: "unfollow", stream: "shell" });
    ready = (shell.bots as Frame[]).some(({ id, status }) => id === botId && status === "ready");
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const taskId = madeBy(await send(app, "command", "task.create", { botId, title: "Chores" }));
  const shownTo = async (
    peer: Peer,
    done: (shown: Frame) => boolean = () => true,
    of: string = taskId,
  ) => {
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId: of });
      const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === of);
      peer.send({ t: "unfollow", stream: "task", taskId: of });
      if (done(shown)) return shown;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const over = ({ status }: Frame) => status !== "running" && status !== "queued";
  return {
    ...{ engine, app, botId, taskId, plays, shownTo },
    /** Turns wait until what it returns is called. */
    hold() {
      let go = () => {};
      held = new Promise((resolve) => (go = resolve));
      return go;
    },
    say: (text: string, by: Peer = app, to: string = taskId) =>
      send(by, "command", "message.send", { taskId: to, text }).then((result) => {
        expect(result).toMatchObject({ ok: true });
        return result;
      }),
    /** What the bot said last, once `count` turns are over. */
    async said(count: number, of: string = taskId) {
      const { messages } = await shownTo(
        app,
        ({ turns }) => (turns as Frame[]).filter(over).length >= count,
        of,
      );
      return (messages as Frame[]).filter(({ role }) => role === "bot").at(-1)?.text;
    },
    /** The lines of the task's changes, as `peer` is sent them. */
    lines: async (peer: Peer = app, of: string = taskId) =>
      ((await shownTo(peer, undefined, of)).messages as Frame[]).filter(
        ({ change }) => change !== undefined,
      ),
    /** An app paired with a code, by its own name. */
    async pairDevice(name = "Laptop") {
      const { value } = await send(app, "call", "device.code.create", {});
      const device = await connect(engine.port);
      device.send({
        ...{ t: "hello", protocol: ENGINE_PROTOCOL },
        pair: { code: (value as Frame).code, name },
      });
      const welcome = await device.next();
      expect(welcome).toMatchObject({ t: "welcome" });
      const { id, token } = welcome.device as { id: string; token: string };
      return { device, id, credential: token };
    },
    async welcomed(credential: string) {
      const peer = await connect(engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      return peer;
    },
  };
}
const changeOf = (line: Frame) => line.change as Frame;
const undo = (peer: Peer, line: Frame) =>
  send(peer, "command", "setting.undo", { changeId: changeOf(line).changeId });
/** Undo pressed on `peer`, with what the app `app` answers: what it was asked, and the result. */
async function undoWith(peer: Peer, app: Peer, line: Frame, answer: Frame) {
  const id = `u-${++ids}`;
  const { changeId } = changeOf(line);
  peer.send({ t: "command", id, kind: "setting.undo", payload: { changeId } });
  const request = await answers(app, answer);
  return { request, result: await until(peer, (frame) => frame.id === id) };
}

/** An engine on which Ada turned the person's app from Light to Dark. */
async function dark(before?: Parameters<typeof engineWith>[1]) {
  const e = await engineWith({ [DARK]: [goDark] }, before);
  await carries(e.app);
  await e.say(DARK);
  await answers(e.app, { set: { from: L, to: D } });
  expect(await e.said(1)).toBe(W.done(SAID));
  const [line] = await e.lines();
  return { ...e, line: line! };
}

describe("#3873: a bot changes a setting of the app the person writes from", () => {
  it("#3873: the app the message came from is asked, with no card, and the line is what that app says it did", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    await e.say(DARK);
    // The app says what its own control calls it now, whatever was asked.
    const request = await answers(e.app, { set: { from: L, to: D } });
    expect(request).toEqual({
      ...{ t: "app-settings.request", requestId: expect.any(String) },
      ...{ do: "set", setting: "appearance", value: "dark" },
    });
    expect(await e.said(1)).toBe(W.done(SAID));
    const [line, ...more] = await e.lines();
    expect(more).toEqual([]);
    expect(line).toMatchObject({ role: "system", text: SAID, change: { undone: false } });
    expect((await e.shownTo(e.app)).requests).toEqual([]);
  });

  it("#3873: a message from another device asks that device's app and never the first one", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const { device } = await e.pairDevice();
    await carries(device);
    await e.say(DARK, device);
    await answers(device, { set: { from: L, to: D } });
    expect(await e.said(1)).toBe(W.done("Ada set Appearance to Dark on Laptop."));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: with that app closed the bot says so, no other app is asked, and nothing changes once it opens again", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const { device, id, credential } = await e.pairDevice();
    await markOwn(e.app, device, id);
    await carries(device);
    const go = e.hold();
    await e.say(DARK, device);
    device.socket.close();
    await device.closed;
    go();
    expect(await e.said(1)).toBe(W.closed("Laptop"));
    const again = await e.welcomed(credential);
    await carries(again);
    await e.lines(again);
    expect(askedEver(again)).toBe(false);
    expect(askedEver(e.app)).toBe(false);
    expect(await e.lines()).toEqual([]);
  });

  it("#3873: with words from two of the person's devices in one run, the bot asks which one, and neither is asked", async () => {
    const e = await engineWith({
      [DARK]: [tool("ask", "ask_question", { question: "Now?" }), goDark],
    });
    await carries(e.app);
    const { device } = await e.pairDevice();
    await carries(device);
    await e.say(DARK, device);
    const open = ({ requests }: Frame) => (requests as Frame[]).length > 0;
    const [card] = (await e.shownTo(e.app, open)).requests as Frame[];
    await e.say("And this");
    await e.shownTo(e.app, ({ messages }) =>
      (messages as Frame[]).some(({ text, status }) => text === "And this" && status === "steered"),
    );
    const answer = { turnId: card!.turnId, requestId: card!.id, answer: { text: "Yes" } };
    expect(await send(device, "command", "request.answer", answer)).toMatchObject({ ok: true });
    expect(await e.said(1)).toBe(W.whichDevice);
    expect([askedEver(device), askedEver(e.app)]).toEqual([false, false]);
  });

  it("#3873: an iPhone is told where the person can change it, and is asked nothing", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const { device } = await e.pairDevice("iPhone");
    await e.say(DARK, device);
    expect(await e.said(1)).toBe(W.phone);
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: an app that names no settings is an older one, and one that names others is asked nothing", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    e.app.send({ t: "follow", stream: "shell" });
    await until(e.app, (frame) => frame.t === "shell");
    await e.say(DARK);
    expect(await e.said(1)).toBe(W.older("Studio", "Settings › Appearance"));
    await carries(e.app, ["theme"]);
    await e.say(DARK);
    expect(await e.said(2)).toBe(W.older("Studio", "Settings › Appearance"));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: each thing the app didn't do is said, with no line", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const place = "Settings › Appearance";
    const ends: [Frame, string][] = [
      [{ set: { from: D, to: D } }, W.already("Appearance", "Dark", "Studio")],
      [{ refused: "busy" }, W.busy("Studio")],
      [{ refused: "not-saved" }, W.notSaved("Studio")],
      [{ refused: "no-window" }, W.closed("Studio")],
      [{ refused: "no-answer" }, W.gone("Studio")],
      [{ refused: "not-allowed" }, W.older("Studio", place)],
      [{ refused: "not-found", choices: ["Dark"] }, W.noSuch("dark", "Studio", ["Dark"])],
      // A shape the engine doesn't know says nothing of what was done.
      [{ set: { from: L, to: { ...D, more: 1 } } }, W.gone("Studio")],
    ];
    for (const [n, [answer, said]] of ends.entries()) {
      await e.say(DARK);
      await answers(e.app, answer);
      expect(await e.said(n + 1)).toBe(said);
    }
    expect(await e.lines()).toEqual([]);
  });

  it("#3873: a value the setting doesn't have is refused before any app is asked", async () => {
    const e = await engineWith({
      [DARK]: [tool("bad", "change_app_setting", { setting: "appearance", value: "blue" })],
    });
    await carries(e.app);
    await e.say(DARK);
    expect(await e.said(1)).toBe(W.badValue("appearance", ["light", "dark", "system"]));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: a read gives the bot each setting by its name and the themes there are, and writes no line", async () => {
    const e = await engineWith({ [READ]: [tool("read", "read_app_settings")] });
    await carries(e.app);
    await e.say(READ);
    const settings = [
      { setting: "appearance", name: "Dark" },
      { setting: "theme", name: "Ocean", choices: ["Clawtrate", "Ocean"] },
      { setting: "newer_than_this_engine", name: "On" },
    ];
    expect(await answers(e.app, { settings })).toEqual({
      ...{ t: "app-settings.request", requestId: expect.any(String), do: "read" },
    });
    expect(await e.said(1)).toBe(
      `${W.read("Studio")}\n- appearance: Dark\n- theme: Ocean (it has Clawtrate, Ocean)`,
    );
    expect(await e.lines()).toEqual([]);
  });

  it("#3873: a change made after the run was stopped has its line all the same", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    await e.say(DARK);
    const { requestId } = await requestOf(e.app);
    const { turns } = await e.shownTo(e.app);
    const running = (turns as Frame[]).find(({ status }) => status === "running")!;
    expect(await send(e.app, "command", "turn.stop", { turnId: running.id })).toMatchObject({
      ok: true,
    });
    const answer = { set: { from: L, to: D } };
    await send(e.app, "call", "app-settings.answer", { requestId, answer });
    await e.shownTo(e.app, ({ messages }) =>
      (messages as Frame[]).some(({ text }) => text === SAID),
    );
  });

  it("#3873: an answer is taken once, and only from the app that was asked", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const { device } = await e.pairDevice();
    await carries(device);
    await e.say(DARK);
    const { requestId } = await requestOf(e.app);
    const answer = { set: { from: L, to: D } };
    const says = (peer: Peer) => send(peer, "call", "app-settings.answer", { requestId, answer });
    expect(await says(device)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(await says(e.app)).toMatchObject({ ok: true });
    expect(await says(e.app)).toMatchObject({ ok: false, reason: "not allowed" });
  });
});

describe("#3873: whose words may change a device", () => {
  it("#3873: a task the bot started itself changes nothing and asks no app", async () => {
    const e = await engineWith({
      "Start one": [
        tool("start", "start_task", { title: "Later", message: DARK, handoff: "background" }),
      ],
      [DARK]: [goDark],
    });
    await carries(e.app);
    await e.say("Start one");
    await e.said(1);
    e.app.send({ t: "follow", stream: "shell" });
    const { tasks } = await until(e.app, (frame) => frame.t === "shell");
    const started = (tasks as Frame[]).find(({ title }) => title === "Later")!;
    await e.shownTo(
      e.app,
      ({ messages }) => (messages as Frame[]).some(({ text }) => text === W.notAsked),
      String(started.id),
    );
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: with several people, each one's words change their own device, and a run that read someone else's words changes none", async () => {
    let sams = "";
    const plays: Record<string, ScriptStep[]> = { [DARK]: [goDark] };
    const e = await engineWith(plays, (record, db) => {
      sams = addDevice(record, db, "sam", ["read", "operate"]);
      addPerson(db);
    });
    await carries(e.app);
    const sam = await e.welcomed(sams);
    await carries(sam);
    // A chat only Sam wrote in changes Sam's device.
    const theirs = madeBy(
      await send(sam, "command", "task.create", { botId: e.botId, title: "Mine", text: DARK }),
    );
    expect(theirs).toBeDefined();
    await answers(sam, { set: { from: L, to: D } });
    expect(askedEver(e.app)).toBe(false);
    // The owner's own run, once it read what Sam wrote, changes nothing.
    plays[DARK] = [tool("read", "read_task", { task_id: theirs }), goDark];
    await e.say(DARK);
    expect(await e.said(1)).toBe(W.othersRead("Studio"));
    expect(askedEver(e.app)).toBe(false);
    // Theirs alone, it asks the owner's app.
    plays[DARK] = [goDark];
    await e.say(DARK);
    await answers(e.app, { set: { from: L, to: D } });
    expect(await e.said(2)).toBe(W.done(SAID));
  });

  it("#3873: once someone else wrote in the chat, a later message there changes no device, and the bot says why", async () => {
    let sams = "";
    const e = await engineWith({ [DARK]: [goDark] }, (record, db) => {
      sams = addDevice(record, db, "sam", ["read", "operate"]);
      addPerson(db);
    });
    await carries(e.app);
    const sam = await e.welcomed(sams);
    await carries(sam);
    // Each writes only in their own chats, and the chats of someone removed are the owner's.
    const words = { botId: e.botId, title: "Mine", text: "Whenever I say hello, go dark" };
    const theirs = madeBy(await send(sam, "command", "task.create", words));
    expect(await e.said(1, theirs)).toBe("Noted.");
    expect(await send(e.app, "command", "person.remove", { personId: "sam" })).toMatchObject({
      ok: true,
    });
    await e.say(DARK, e.app, theirs);
    expect(await e.said(2, theirs)).toBe(
      "Someone else has written in this chat, so nothing was changed. The person can change it in " +
        "Settings on Studio, or ask in a new chat with you.",
    );
    expect([askedEver(e.app), askedEver(sam)]).toEqual([false, false]);
    expect(await e.lines(e.app, theirs)).toEqual([]);
  });
});

describe("#3873: Undo of a setting of the app's own", () => {
  it("#3873: Undo has the same app put back what was there, and the line then says so", async () => {
    const e = await dark();
    const { request, result } = await undoWith(e.app, e.app, e.line, { set: { from: D, to: L } });
    expect(request).toMatchObject({
      ...{ do: "put-back", setting: "appearance", value: "light", was: "dark" },
    });
    expect(result).toMatchObject({ ok: true });
    expect(changeOf((await e.lines())[0]!)).toMatchObject({
      ...{ undone: true, undoneText: "Appearance is Light again on Studio." },
    });
  });

  it("#3873: pressed on another of the person's devices, it is carried to the app the change was made in", async () => {
    const e = await dark();
    const { device } = await e.pairDevice();
    expect(changeOf((await e.lines(device))[0]!)).toMatchObject({ yours: true });
    const { result } = await undoWith(device, e.app, e.line, { set: { from: D, to: L } });
    expect(result).toMatchObject({ ok: true });
    expect(askedEver(device)).toBe(false);
  });

  it("#3873: each Undo that couldn't be done says why, and one that may still go through can be pressed again", async () => {
    const e = await dark();
    const words = APP_SETTING_WORDS;
    const ends: [Frame, string, boolean][] = [
      [{ refused: "no-window" }, words.noApp("Studio"), true],
      [{ refused: "busy" }, words.busy("Studio"), true],
      [{ refused: "not-saved" }, words.notSaved("Studio"), true],
      [{ refused: "not-allowed" }, words.olderApp("Studio"), true],
      [{ refused: "not-found" }, words.notThere("Light"), false],
      [{ refused: "changed" }, "That was changed again since, so it was left as it is.", false],
    ];
    for (const [answer, reason, again] of ends) {
      const { result } = await undoWith(e.app, e.app, e.line, answer);
      expect(result).toMatchObject({ ok: false, reason });
      expect(result.kind).toBe(again ? "undo-unfinished" : undefined);
    }
    // Its window didn't answer: that isn't known, and isn't said to have failed.
    const { result } = await undoWith(e.app, e.app, e.line, { refused: "no-answer" });
    expect(result).toMatchObject({ ok: false, reason: words.gone("Studio"), kind: "undo-unknown" });
    expect(changeOf((await e.lines())[0]!)).toMatchObject({ undone: false });
  });

  it("#3873: an app that closed before it answered an Undo may have done it, and pressed again it counts as undone", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    const { device, credential } = await e.pairDevice();
    await carries(device);
    await e.say(DARK, device);
    await answers(device, { set: { from: L, to: D } });
    await e.said(1);
    const [line] = await e.lines();
    const { changeId } = changeOf(line!);
    e.app.send({ t: "command", id: "u-cut", kind: "setting.undo", payload: { changeId } });
    await requestOf(device);
    device.socket.close();
    expect(await until(e.app, (frame) => frame.id === "u-cut")).toMatchObject({
      ...{ ok: false, kind: "undo-unknown" },
      reason:
        "Clawtrate on Laptop closed before it answered, so Undo may not have gone through. " +
        "Open it there, then try again.",
    });
    // It had put it back: the same press finds the old value there.
    const again = await e.welcomed(credential);
    await carries(again);
    const { request, result } = await undoWith(e.app, again, line!, { set: { from: L, to: L } });
    expect(request).toMatchObject({ do: "put-back", value: "light", was: "dark" });
    expect(result).toMatchObject({ ok: true });
    expect(changeOf((await e.lines())[0]!)).toMatchObject({ undone: true });
  });

  it("#3873: with the app of the change closed, Undo says to open it, and changes nothing later", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    const { device } = await e.pairDevice();
    await carries(device);
    await e.say(DARK, device);
    await answers(device, { set: { from: L, to: D } });
    await e.said(1);
    const [line] = await e.lines();
    device.socket.close();
    await device.closed;
    expect(await undo(e.app, line!)).toMatchObject({
      ...{ ok: false, reason: "Open Clawtrate on Laptop to change this back." },
      kind: "undo-unfinished",
    });
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: a newer change of the same setting there takes the Undo of the one before", async () => {
    const e = await dark();
    e.plays[DARK] = [
      tool("light", "change_app_setting", { setting: "appearance", value: "light" }),
    ];
    await e.say(DARK);
    await answers(e.app, { set: { from: D, to: L } });
    await e.said(2);
    const before = e.app.texts.filter((text) => text.includes('"app-settings.request"')).length;
    expect(await undo(e.app, e.line)).toMatchObject({ ok: false });
    expect(e.app.texts.filter((text) => text.includes('"app-settings.request"'))).toHaveLength(
      before,
    );
  });

  it("#3873: with several people, everyone else sees the line without Undo and is refused it, an Owner too", async () => {
    const tokens: Record<string, string> = {};
    const e = await dark((record, db) => {
      tokens.sam = addDevice(record, db, "sam", ["read", "operate"]);
      tokens.noor = addDevice(record, db, "noor", ["read", "operate", "manage"]);
      addPerson(db);
      addPerson(db, "noor", "owner");
    });
    const before = e.app.texts.length;
    for (const person of ["sam", "noor"]) {
      const by = await e.welcomed(tokens[person]!);
      expect(changeOf((await e.lines(by))[0]!), person).toMatchObject({ yours: false });
      expect(await undo(by, e.line), person).toMatchObject({ ok: false, reason: "not allowed" });
    }
    expect(e.app.texts.slice(before).join()).not.toContain("app-settings.request");
    expect(changeOf((await e.lines())[0]!)).toMatchObject({ yours: true, undone: false });
  });

  it("#3873: a Member undoes the change of their own device, which another of the engine's people can't", async () => {
    let sams = "";
    const e = await engineWith({ [DARK]: [goDark] }, (record, db) => {
      sams = addDevice(record, db, "sam", ["read", "operate"]);
      addPerson(db);
    });
    const sam = await e.welcomed(sams);
    await carries(sam);
    const chat = { botId: e.botId, title: "Mine", text: DARK };
    const theirs = madeBy(await send(sam, "command", "task.create", chat));
    await answers(sam, { set: { from: L, to: D } });
    await e.said(1, theirs);
    const [line] = await e.lines(sam, theirs);
    expect(changeOf(line!)).toMatchObject({ yours: true });
    expect(changeOf((await e.lines(e.app, theirs))[0]!)).toMatchObject({ yours: false });
    expect(await undo(e.app, line!)).toMatchObject({ ok: false, reason: "not allowed" });
    const { result } = await undoWith(sam, sam, line!, { set: { from: D, to: L } });
    expect(result).toMatchObject({ ok: true });
  });
});

describe("#3873: what the engine takes from an app", () => {
  it("#3873: an answer of any other shape is none, and names are cleaned", () => {
    const set = { do: "set", setting: "show_commands" } as const;
    const on = { value: "on", name: "On" };
    const off = { value: "off", name: "Off" };
    expect(checkedAppAnswer(set, { set: { from: off, to: on } })).toEqual({
      set: { from: off, to: on },
    });
    for (const bad of [
      null,
      [],
      {},
      { set: { from: off } },
      { set: { from: off, to: { value: "maybe", name: "Maybe" } } },
      { set: { from: off, to: on }, more: 1 },
      { refused: "because" },
      { refused: "busy", why: "x" },
      { settings: [] },
      { set: { from: off, to: { value: "x".repeat(301), name: "On" } } },
    ])
      expect(checkedAppAnswer(set, bad), JSON.stringify(bad)).toBeUndefined();
    const theme = { do: "set", setting: "theme" } as const;
    const named = { value: "b", name: "Ocean\n\u202eblue" };
    const cleaned = checkedAppAnswer(theme, {
      set: { from: { value: "a", name: "A" }, to: named },
    });
    expect(JSON.stringify(cleaned)).not.toMatch(/\\n|\u202e/u);
  });

  it("#3873: an app with more themes than an answer lists says there is no such one, with the first of them", () => {
    const names = Array.from({ length: 80 }, (_, n) => `Theme ${n + 1}`);
    const theme = { do: "set", setting: "theme" } as const;
    const refused = checkedAppAnswer(theme, { refused: "not-found", choices: names });
    expect(refused).toEqual({ refused: "not-found", choices: names.slice(0, 64) });
    const settings = [{ setting: "theme", name: "Theme 1", choices: names }];
    expect(checkedAppAnswer({ do: "read" }, { settings })).toEqual({
      settings: [{ setting: "theme", name: "Theme 1", choices: names.slice(0, 64) }],
    });
  });

  it("#3873: a value is taken as the setting has it, and a theme only by a name with nothing hidden", () => {
    expect(appValueOf("appearance", " Dark ")).toBe("dark");
    expect(appValueOf("appearance", "night")).toBeUndefined();
    expect(appValueOf("theme", "Ocean")).toBe("Ocean");
    expect(appValueOf("theme", "Oc\u200bean\n")).toBeUndefined();
  });

  it("#3873: a request ends as its app's connection goes, and none waits for an app to open", async () => {
    const requests = createAppRequests();
    requests.knows(() => ({ name: "Studio", phone: false, open: false }));
    const asked = { do: "set", setting: "appearance", value: "dark" } as const;
    expect(await requests.ask("app-1", asked)).toEqual({ kind: "closed" });
    const sent: unknown[] = [];
    const carrier: AppCarrier = {
      ...{ from: "app-1", eligible: () => true, carries: () => true },
      send: (request) => void sent.push(request),
    };
    const leave = requests.join(carrier);
    expect(sent).toEqual([]);
    const waiting = requests.ask("app-1", asked);
    expect(sent).toHaveLength(1);
    leave();
    expect(await waiting).toEqual({ kind: "gone" });
  });
});
