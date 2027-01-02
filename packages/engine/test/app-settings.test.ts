// A bot's change to the settings the person's app keeps on its own device (#3873). Bots run on the
// scripted agent, and the apps are sockets the test drives. No device, app or person here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  APP_SETTING_WORDS,
  APP_SETTINGS,
  appEndOf,
  appValueOf,
  checkedAppAnswer,
  createAppRequests,
  KEY_LIMIT_MS,
  type AppCarrier,
} from "../src/app-settings.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import {
  APP_SETTINGS_TOOL_WORDS as W,
  APP_SETTINGS_TOOLS,
  OPEN_VOICE_WORDS as V,
} from "../src/tools/app-settings.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import {
  connect,
  manualClock,
  markOwn,
  owner,
  SECRET,
  until,
  type Frame,
  type Peer,
} from "./socket.ts";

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
/** The scripted bot echoes the separate advice as well as the words of the action. */
function linked(
  e: Awaited<ReturnType<typeof engineWith>>,
  words: string,
  place: "updates" | "speech-key" | "appearance",
  app = "local",
  service = "openai",
) {
  const label = { updates: "Updates", appearance: "Appearance", "speech-key": "speech key" }[place];
  const tail = place === "speech-key" ? "/" + service : "";
  return `${words}\nEnd your reply with [Open ${label}](clawtrate-setting:place/${place}/${e.engine.engineId}/${app}${tail})`;
}

const goDark = tool("dark", "change_app_setting", { setting: "appearance", value: "dark" });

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
  const clock = manualClock();
  const engine = await startEngine({
    home,
    env: {},
    ownerSecret: SECRET,
    agents: new Map(KNOWN_AGENTS.map((kind) => [kind, adapter] as const)),
    clock,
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
    ...{ engine, app, botId, taskId, plays, shownTo, clock, home },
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

  it("#3873: an iPhone reports its limits, and is asked nothing", async () => {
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
    expect(await e.said(1)).toBe(linked(e, W.older("Studio"), "updates"));
    await carries(e.app, ["theme"]);
    await e.say(DARK);
    expect(await e.said(2)).toBe(linked(e, W.older("Studio"), "updates"));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: each thing the app didn't do is said, with no line", async () => {
    const e = await engineWith({ [DARK]: [goDark] });
    await carries(e.app);
    const ends: [Frame, string][] = [
      [{ set: { from: D, to: D } }, W.already("Appearance", "is", "Dark", "Studio")],
      [{ refused: "busy" }, W.busy("Studio")],
      [{ refused: "not-saved" }, W.notSaved("Studio")],
      [{ refused: "no-window" }, W.closed("Studio")],
      [{ refused: "no-answer" }, W.gone("Studio")],
      [{ refused: "not-allowed" }, linked(e, W.older("Studio"), "updates")],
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
      ...{ t: "app-settings.request", requestId: expect.any(String), do: "read", of: e.taskId },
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

describe("#3873: a bot changes the notifications of the app the person writes from", () => {
  const ON = { value: "on", name: "On" };
  const OFF = { value: "off", name: "Off" };
  const NONE = { value: "off 22:00-08:00", name: "Off" };
  const NIGHT = { value: "on 22:00-08:00", name: "10 PM to 8 AM" };
  const FOLLOWS = { value: "bot", name: "the same as Ada's" };
  const change = (input: Frame) => [tool("change", "change_app_setting", input)];

  it("#3873: each change is asked of the app with whose it is, has its own words, and Undo has its own too", async () => {
    const e = await engineWith({ [DARK]: [] });
    const otto = madeBy(
      await send(e.app, "command", "bot.create", {
        ...{ name: "Otto", job: "Helps.", agent: "claude", permissions: "full" },
      }),
    );
    await carries(e.app);
    const { botId, taskId } = e;
    type Case = [Frame, Frame, { from: Frame; to: Frame }, string, string];
    const cases: Case[] = [
      [
        { setting: "notifications", value: "off" },
        { value: "off" },
        { from: ON, to: OFF },
        "Ada turned off notifications on Studio.",
        "Notifications are on again on Studio.",
      ],
      [
        { setting: "bot_notifications", value: "off", bot: "otto" },
        { value: "off", of: otto },
        { from: ON, to: OFF },
        "Ada turned off notifications from Otto on Studio.",
        "Notifications from Otto are on again on Studio.",
      ],
      [
        { setting: "bot_notifications", value: "off" },
        { value: "off", of: botId },
        { from: ON, to: OFF },
        "Ada turned off its own notifications on Studio.",
        "Notifications from Ada are on again on Studio.",
      ],
      [
        { setting: "chat_notifications", value: "off" },
        { value: "off", of: taskId },
        { from: FOLLOWS, to: OFF },
        "Ada turned off notifications for this chat on Studio.",
        "Notifications for this chat follow Ada's again on Studio.",
      ],
      [
        { setting: "chat_notifications", value: "bot" },
        { value: "bot", of: taskId },
        { from: ON, to: FOLLOWS },
        "Notifications for this chat now follow Ada's on Studio.",
        "Notifications for this chat are on again on Studio.",
      ],
      [
        { setting: "quiet_hours", value: "22:00 - 8:00" },
        { value: "22:00-08:00" },
        { from: NONE, to: NIGHT },
        "Ada set quiet hours on Studio: 10 PM to 8 AM.",
        "Quiet hours are off again on Studio.",
      ],
      [
        { setting: "quiet_hours", value: "off" },
        { value: "off" },
        { from: NIGHT, to: NONE },
        "Ada turned off quiet hours on Studio.",
        "Quiet hours are 10 PM to 8 AM again on Studio.",
      ],
    ];
    for (const [n, [input, asked, { from, to }, said, undone]] of cases.entries()) {
      e.plays[DARK] = change(input);
      await e.say(DARK);
      const request = await answers(e.app, { set: { from, to } });
      const { setting } = input;
      expect(request).toEqual({
        ...{
          t: "app-settings.request",
          requestId: expect.any(String),
          do: "set",
          setting,
          ...asked,
        },
      });
      const stays = setting !== "quiet_hours" && to === OFF ? ` ${W.staysOff} ${W.notPhones}` : "";
      expect(await e.said(n + 1)).toBe(`${W.done(said)}${stays}`);
      const line = (await e.lines()).at(-1)!;
      expect(line.text).toBe(said);
      const { request: back, result } = await undoWith(e.app, e.app, line, {
        set: { from: to, to: from },
      });
      expect(back).toMatchObject({ do: "put-back", value: from.value, was: to.value });
      expect(back.of).toBe(asked.of);
      expect(result).toMatchObject({ ok: true });
      expect(changeOf((await e.lines()).at(-1)!).undoneText).toBe(undone);
    }
  });

  /** Off until Tuesday, as an app answers. */
  const TUESDAY = { value: "off until 1782190800000", name: "Tuesday, 8 AM" };

  it("#5081: off for a while is asked with its end, its line says until when, and Undo has its words", async () => {
    const e = await engineWith({ [DARK]: [] });
    await carries(e.app);
    const { botId, taskId } = e;
    type Case = [Frame, Frame, { from: Frame; to: Frame }, string, string];
    const cases: Case[] = [
      [
        { setting: "notifications", value: "off", until: "Morning" },
        { value: "off morning" },
        { from: ON, to: TUESDAY },
        "Ada turned off notifications on Studio until Tuesday, 8 AM.",
        "Notifications are on again on Studio.",
      ],
      [
        { setting: "bot_notifications", value: "off", until: "hour" },
        { value: "off hour", of: botId },
        { from: ON, to: TUESDAY },
        "Ada turned off its own notifications on Studio until Tuesday, 8 AM.",
        "Notifications from Ada are on again on Studio.",
      ],
      [
        { setting: "bot_notifications", value: "on" },
        { value: "on", of: botId },
        { from: TUESDAY, to: ON },
        "Ada turned on its own notifications on Studio.",
        "Notifications from Ada are off again on Studio until Tuesday, 8 AM.",
      ],
      [
        { setting: "chat_notifications", value: "off", until: "9:30" },
        { value: "off 09:30", of: taskId },
        { from: FOLLOWS, to: { ...TUESDAY, value: `${TUESDAY.value} then on` } },
        "Ada turned off notifications for this chat on Studio until Tuesday, 8 AM.",
        "Notifications for this chat follow Ada's again on Studio.",
      ],
    ];
    for (const [n, [input, asked, { from, to }, said, undone]] of cases.entries()) {
      e.plays[DARK] = change(input);
      await e.say(DARK);
      expect(await answers(e.app, { set: { from, to } })).toMatchObject(asked);
      const ends = to === ON ? "" : ` ${W.endsThen} ${W.notPhones}`;
      expect(await e.said(n + 1)).toBe(`${W.done(said)}${ends}`);
      const line = (await e.lines()).at(-1)!;
      expect(line.text).toBe(said);
      const { request } = await undoWith(e.app, e.app, line, { set: { from: to, to: from } });
      expect(request).toMatchObject({ value: from.value, was: to.value });
      expect(changeOf((await e.lines()).at(-1)!).undoneText).toBe(undone);
    }
  });

  it("#5081: an Undo of an end that is over by then says so, and changes nothing", async () => {
    const e = await engineWith({ [DARK]: change({ setting: "notifications", value: "on" }) });
    await carries(e.app);
    await e.say(DARK);
    await answers(e.app, { set: { from: TUESDAY, to: ON } });
    await e.said(1);
    const line = (await e.lines()).at(-1)!;
    const { result } = await undoWith(e.app, e.app, line, { refused: "passed" });
    const reason = "That time has passed, so nothing was changed.";
    expect(result).toMatchObject({ ok: false, reason });
    expect(result.kind).toBeUndefined();
  });

  it("#5081: a bot that asks for an end that stands is told until when they are off, and that it ends then", async () => {
    const e = await engineWith({
      [DARK]: change({ setting: "notifications", value: "off", until: "morning" }),
    });
    await carries(e.app);
    await e.say(DARK);
    await answers(e.app, { set: { from: TUESDAY, to: TUESDAY } });
    expect(await e.said(1)).toBe(
      "Notifications are already off until Tuesday, 8 AM on Studio. Nothing was changed. " +
        "They come on again by themselves then.",
    );
    expect(await e.lines()).toEqual([]);
  });

  it("#5081: an app that carries only the look counts as too old, and an end for anything else asks no app", async () => {
    const e = await engineWith({ [DARK]: [] });
    await carries(e.app, ["appearance", "theme"]);
    const cases: [Frame, string][] = [
      [
        { setting: "notifications", value: "off", until: "hour" },
        linked(e, W.older("Studio"), "updates"),
      ],
      [{ setting: "notifications", value: "on", until: "hour" }, W.badEnd],
      [{ setting: "notifications", value: "off", until: "friday" }, W.badEnd],
      [{ setting: "quiet_hours", value: "off", until: "hour" }, W.badEnd],
    ];
    for (const [n, [input, said]] of cases.entries()) {
      e.plays[DARK] = change(input);
      await e.say(DARK);
      expect(await e.said(n + 1)).toBe(said);
    }
    expect(askedEver(e.app)).toBe(false);
    expect(await e.lines()).toEqual([]);
  });

  it("#5081: an end is taken from an app only as a moment, and only for notifications", () => {
    const from = ON;
    const taken = (setting: string, to: Frame) =>
      checkedAppAnswer({ do: "set", setting }, { set: { from, to } }) !== undefined;
    expect(taken("bot_notifications", TUESDAY)).toBe(true);
    expect(taken("bot_notifications", { ...TUESDAY, value: "off until Tuesday" })).toBe(false);
    expect(taken("show_commands", TUESDAY)).toBe(false);
    expect(appEndOf("notifications", " 7:05 ")).toBe("off 07:05");
    for (const bad of ["24:00", "tomorrow", ""])
      expect(appEndOf("notifications", bad), bad).toBeUndefined();
  });

  it("#3873: Undo about a bot or a chat the app shows no more says so, and changes nothing", async () => {
    const e = await engineWith({ [DARK]: [] });
    await carries(e.app);
    const cases = [
      ["bot_notifications", "Ada isn't there any more, so nothing was changed."],
      ["chat_notifications", "That chat isn't there any more, so nothing was changed."],
    ] as const;
    for (const [n, [setting, reason]] of cases.entries()) {
      e.plays[DARK] = change({ setting, value: "off" });
      await e.say(DARK);
      await answers(e.app, { set: { from: ON, to: OFF } });
      await e.said(n + 1);
      const line = (await e.lines()).at(-1)!;
      const { result } = await undoWith(e.app, e.app, line, { refused: "not-found" });
      expect(result).toMatchObject({ ok: false, reason });
      expect(result.kind).toBeUndefined();
    }
  });

  it("#3873: one bot's change leaves the Undo of another bot's", async () => {
    const e = await engineWith({ [DARK]: [] });
    await send(e.app, "command", "bot.create", {
      ...{ name: "Otto", job: "Helps.", agent: "claude", permissions: "full" },
    });
    await carries(e.app);
    for (const [n, more] of [{ bot: "Otto" }, {}, { bot: "Otto" }].entries()) {
      e.plays[DARK] = change({
        setting: "bot_notifications",
        value: n < 2 ? "off" : "on",
        ...more,
      });
      await e.say(DARK);
      await answers(e.app, { set: n < 2 ? { from: ON, to: OFF } : { from: OFF, to: ON } });
      await e.said(n + 1);
    }
    const replaced = (await e.lines()).map((line) => changeOf(line).replacedBy !== undefined);
    expect(replaced).toEqual([true, false, false]);
  });

  it("#3873: a bot there isn't, a bot named for another setting and times that aren't any ask no app", async () => {
    const e = await engineWith({ [DARK]: [] });
    await carries(e.app);
    const cases: [Frame, string][] = [
      [{ setting: "bot_notifications", value: "off", bot: "Nobody" }, W.noBot],
      [{ setting: "notifications", value: "off", bot: "Ada" }, W.noBotHere],
      [
        { setting: "quiet_hours", value: "until tomorrow" },
        W.badValue("quiet_hours", ["on", "off", "times such as 22:00-08:00"]),
      ],
    ];
    for (const [n, [input, said]] of cases.entries()) {
      e.plays[DARK] = change(input);
      await e.say(DARK);
      expect(await e.said(n + 1)).toBe(said);
    }
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: a change the app refuses while notifications are off, or of a chat it doesn't show, says so with no line", async () => {
    const e = await engineWith({ [DARK]: change({ setting: "chat_notifications", value: "off" }) });
    await carries(e.app);
    const ends: [Frame, string][] = [
      [{ refused: "notifications-off" }, W.notificationsOff("Studio")],
      [{ refused: "not-found" }, W.notListed("chat", "Studio")],
      [
        { set: { from: OFF, to: OFF } },
        W.already("Notifications for this chat", "are", "Off", "Studio"),
      ],
    ];
    for (const [n, [answer, said]] of ends.entries()) {
      await e.say(DARK);
      await answers(e.app, answer);
      expect(await e.said(n + 1)).toBe(said);
    }
    expect(await e.lines()).toEqual([]);
  });

  it("#3873: a read names the chat it is asked in to an app that keeps chats, and lists the bots that are off", async () => {
    const e = await engineWith({ [READ]: [tool("read", "read_app_settings")] });
    await carries(e.app);
    await e.say(READ);
    const settings = [
      { setting: "notifications", name: "On" },
      { setting: "bot_notifications", name: "Off for some bots", choices: ["Otto"] },
      { setting: "device_time", name: "Wednesday, 17:05" },
    ];
    expect(await answers(e.app, { settings })).toMatchObject({ do: "read", of: e.taskId });
    expect(await e.said(1)).toBe(
      `${W.read("Studio")}\n- notifications: On\n- bot_notifications: Off for some bots (off for Otto)\nIts clock shows Wednesday, 17:05.`,
    );
  });
});

describe("#3873: a bot sets and looks for updates of the app the person writes from", () => {
  const STABLE = { value: "stable", name: "Stable" };
  const BETA = { value: "beta", name: "Beta" };
  const update = (input: Frame = {}) => [tool("update", "check_app_update", input)];

  it("#3873: its channel has its own words and Undo, and back on Stable the bot says which Beta keeps running", async () => {
    const e = await engineWith({ [DARK]: [] });
    await carries(e.app);
    const beta = "Beta \u00b7 1.4.0";
    type Case = [Frame, { from: Frame; to: Frame; stays?: string }, string, string];
    const cases: Case[] = [
      [
        { setting: "update_channel", value: "beta" },
        { from: STABLE, to: BETA },
        "Ada set updates to Beta on Studio.",
        "Updates are set to Stable again on Studio.",
      ],
      [
        { setting: "update_channel", value: "stable" },
        { from: BETA, to: STABLE, stays: beta },
        "Ada set updates to Stable on Studio.",
        "Updates are set to Beta again on Studio.",
      ],
    ];
    for (const [n, [input, { stays, ...change }, said, undone]] of cases.entries()) {
      e.plays[DARK] = [tool("change", "change_app_setting", input)];
      await e.say(DARK);
      await answers(e.app, { set: { ...change, ...(stays && { stays }) } });
      const more = stays === undefined ? "" : ` ${W.staysBeta(stays, "Studio")}`;
      expect(await e.said(n + 1)).toBe(`${W.done(said)}${more}`);
      const line = (await e.lines()).at(-1)!;
      expect(line.text).toBe(said);
      const { result } = await undoWith(e.app, e.app, line, {
        set: { from: change.to, to: change.from },
      });
      expect(result).toMatchObject({ ok: true });
      expect(changeOf((await e.lines()).at(-1)!).undoneText).toBe(undone);
    }
  });

  it("#3873: downloading in the background and installing while idle are no settings of the tool, and it says whose they are", async () => {
    const [, change] = APP_SETTINGS_TOOLS;
    expect(change.description).toContain(
      '"Only the person changes this, in Settings › Updates there."',
    );
    const taken = z.object(change.input);
    expect(taken.safeParse({ setting: "update_channel", value: "beta" }).success).toBe(true);
    for (const setting of ["background_download", "idle_install"]) {
      expect(taken.safeParse({ setting, value: "off" }).success, setting).toBe(false);
      expect(Object.keys(APP_SETTINGS)).not.toContain(setting);
    }
    // And a copy that offers one channel says it doesn't show the choice.
    const e = await engineWith({
      [DARK]: [tool("beta", "change_app_setting", { setting: "update_channel", value: "beta" })],
    });
    await carries(e.app);
    await e.say(DARK);
    await answers(e.app, { refused: "not-here" });
    expect(await e.said(1)).toBe(W.notHere("Studio"));
    expect(await e.lines()).toEqual([]);
  });

  it("#8501: starting a manual download only suggests restarting if the app offers it", () => {
    const reply = W.started("The download started.");
    expect(reply).toContain(
      "The person can check Settings › Updates there and restart if offered.",
    );
    expect(reply).not.toContain("the button is");
  });

  it("#8341: a downloaded update may already be with the system and have no restart button", () => {
    const reply = W.ready("1.4.0", "Studio");
    expect(reply).toContain("Clawtrate 1.4.0 was downloaded on Studio.");
    expect(reply).toContain("Settings › Updates");
    expect(reply).not.toContain("the button is");
  });

  it("#9522: with no newer build, the first answer is enough and no other update tool is called", () => {
    expect(W.newest("1.4.0", "Studio")).toBe(
      "There is no newer version yet. Clawtrate on Studio is on 1.4.0. That is the whole answer: say " +
        "it in one sentence and call no other update tool.",
    );
  });

  it("#9522: an update that failed opens Updates, asked for or only looked for, and is the whole answer: not tried again, and no other update tool called", async () => {
    const e = await engineWith({ [READ]: update(), [DARK]: update({ download: true }) });
    await carries(e.app);
    const end =
      "Settings › Updates there says why. That is the whole answer: say it in one sentence, don't " +
      "try again yourself and call no other update tool.";
    const ends = [
      [READ, `Something went wrong with the update on Studio. ${end}`],
      [DARK, `Updating Clawtrate didn't work on Studio. ${end}`],
    ] as const;
    for (const [n, [asked, said]] of ends.entries()) {
      await e.say(asked);
      await answers(e.app, { update: { state: "failed" } });
      expect(await e.said(n + 1)).toBe(linked(e, said, "updates"));
    }
  });

  it("#3873: a check only tells the bot what there is, and a ready one is the person's to restart to", async () => {
    const e = await engineWith({ [READ]: update() });
    await carries(e.app);
    const [version, d] = ["1.4.0", "Studio"];
    const ends: [Frame, string][] = [
      [{ state: "none", version }, W.newest(version, d)],
      [{ state: "offered", version }, W.offered(version, d)],
      [{ state: "downloading", version }, W.downloading(version, d)],
      [{ state: "ready", version }, W.ready(version, d)],
      [
        { state: "ready", version, byItself: true },
        "Clawtrate 1.4.0 is ready on Studio. It installs by itself once that Mac is idle. " +
          "The person can also restart sooner in Settings › Updates there.",
      ],
      [{ state: "failed" }, linked(e, W.updateFailed(d, false), "updates")],
      [{ state: "busy" }, W.updateBusy(d)],
    ];
    for (const [n, [answer, said]] of ends.entries()) {
      await e.say(READ);
      const request = await answers(e.app, { update: answer });
      expect(request).toEqual({
        ...{ t: "app-settings.request", requestId: expect.any(String), do: "check" },
      });
      expect(await e.said(n + 1)).toBe(said);
    }
    const { messages } = await e.shownTo(e.app);
    expect((messages as Frame[]).filter(({ role }) => role === "system")).toEqual([]);
  });

  it("#3873: a download it began has its line, with no Undo, and one that was going already has none", async () => {
    const e = await engineWith({ [DARK]: update({ download: true }) });
    await carries(e.app);
    const lines = async () =>
      ((await e.shownTo(e.app)).messages as Frame[]).filter(({ role }) => role === "system");
    await e.say(DARK);
    const going = { state: "downloading", version: "1.4.0" };
    expect(await answers(e.app, { update: going })).toMatchObject({ do: "download" });
    expect(await e.said(1)).toBe(W.downloading("1.4.0", "Studio"));
    expect(await lines()).toEqual([]);
    await e.say(DARK);
    await answers(e.app, { update: { ...going, started: true } });
    const said = "Ada started downloading Clawtrate 1.4.0 on Studio.";
    expect(await e.said(2)).toBe(W.started(said));
    expect((await lines()).map(({ text, change }) => [text, change])).toEqual([[said, undefined]]);
    await e.say(DARK);
    await answers(e.app, { update: { ...going, started: true, byItself: true } });
    expect(await e.said(3)).toBe(
      `${said} The task shows a line saying so. Once it is downloaded, it installs by itself once ` +
        "that Mac is idle. The person can also restart sooner in Settings › Updates there. " +
        "Nothing tells you when it is ready.",
    );
    await e.say(DARK);
    await answers(e.app, { update: { state: "offered", version: "1.4.0" } });
    expect(await e.said(4)).toBe(W.cantDownload("1.4.0", "Studio"));
  });

  it("#3873: an app that doesn't carry its updates is an older one, and is asked nothing", async () => {
    const e = await engineWith({ [READ]: update() });
    await carries(e.app, ["appearance"]);
    await e.say(READ);
    expect(await e.said(1)).toBe(linked(e, W.older("Studio"), "updates"));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#3873: an answer about an update is taken only whole, and a check never says it began a download", () => {
    const check = { do: "check" } as const;
    const update = { state: "downloading", version: "1.4.0", started: true };
    expect(checkedAppAnswer({ do: "download" }, { update })).toEqual({ update });
    expect(checkedAppAnswer(check, { update })).toEqual({
      update: { state: "downloading", version: "1.4.0" },
    });
    const ready = { state: "ready", version: "1.4.0", byItself: true };
    expect(checkedAppAnswer(check, { update: ready })).toEqual({ update: ready });
    for (const bad of [
      { update: { state: "ready" } },
      { update: { state: "installed", version: "1.4.0" } },
      { update: { state: "busy", why: "x" } },
      { update, more: 1 },
      { settings: [] },
      {},
    ])
      expect(checkedAppAnswer(check, bad), JSON.stringify(bad)).toBeUndefined();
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
      "Someone else has written in this chat, so nothing changed in Clawtrate on Studio.",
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

  it("#8623: Undo names the original app's limits without sending someone to another device", () => {
    expect(APP_SETTING_WORDS.notPaired).toBe("That app isn't paired here any more.");
    expect(APP_SETTING_WORDS.olderApp("Studio")).toBe(
      "This version of Clawtrate on Studio can't undo this change.",
    );
    expect(APP_SETTING_WORDS.notificationsOff(undefined)).toBe(
      "Notifications are off on that device.",
    );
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
      reason: "Clawtrate on Laptop didn't answer, so Undo may not have gone through.",
    });
    // It had put it back: the same press finds the old value there.
    const again = await e.welcomed(credential);
    await carries(again);
    const { request, result } = await undoWith(e.app, again, line!, { set: { from: L, to: L } });
    expect(request).toMatchObject({ do: "put-back", value: "light", was: "dark" });
    expect(result).toMatchObject({ ok: true });
    expect(changeOf((await e.lines())[0]!)).toMatchObject({ undone: true });
  });

  it("#3873: with the app of the change closed, Undo names that device and changes nothing later", async () => {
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
      ...{ ok: false, reason: "Clawtrate needs to be open on Laptop for Undo to work." },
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

  it("#3873: quiet hours are taken as times of day, and an answer only with whether they are on", () => {
    expect(appValueOf("quiet_hours", "9:00–17:30")).toBe("09:00-17:30");
    for (const bad of ["22:00", "24:00-08:00", "22:00-22:00", "10 PM to 8 AM"])
      expect(appValueOf("quiet_hours", bad), bad).toBeUndefined();
    const set = { do: "set", setting: "quiet_hours" } as const;
    const from = { value: "off 22:00-08:00", name: "Off" };
    const to = { value: "on 22:00-08:00", name: "10 PM to 8 AM" };
    expect(checkedAppAnswer(set, { set: { from, to } })).toEqual({ set: { from, to } });
    const bare = { value: "22:00-08:00", name: "10 PM to 8 AM" };
    expect(checkedAppAnswer(set, { set: { from, to: bare } })).toBeUndefined();
  });

  it("#3873: a value is taken as the setting has it, and a theme only by a name with nothing hidden", () => {
    expect(appValueOf("appearance", " Dark ")).toBe("dark");
    expect(appValueOf("appearance", "night")).toBeUndefined();
    expect(appValueOf("theme", "Ocean")).toBe("Ocean");
    expect(appValueOf("theme", "Oc\u200bean\n")).toBeUndefined();
  });

  it("#3873: a request ends as its app's connection goes, and none waits for an app to open", async () => {
    const requests = createAppRequests(() => () => {});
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

describe("#5132: a bot has the app show the way to the page for a speech service's key", () => {
  const ASK = "Dictate with my own OpenAI";
  const openPage = (service = "openai") => tool("page", "open_voice_settings", { service });
  /** Made up. No service gave it out. */
  // No six characters of it in a row are ones an id or a time can have.
  const KEY = "made-up-KEY-qrstuvwxyz-klmnop";
  const carriesKey = (peer: Peer) => carries(peer, [...ALL, "speech_key"]);
  const key = (result: string, microphone = true) => ({ key: { result, microphone } });

  it("#5132: the app is asked for the page in that chat, and each end has its words, with no line in the record", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    const ends = {
      works: "Your OpenAI key works. Dictation uses it now.",
      refused: "OpenAI refused the key.",
      unchecked: "The key is saved, but Clawtrate couldn't check it with OpenAI.",
      "no-credit": "Your OpenAI account is out of credit or over its limit. Check it with OpenAI.",
      "not-allowed": "OpenAI didn't allow this request. Check what this key may do with OpenAI.",
      kept: "Dictation uses the OpenAI key you saved earlier.",
      "in-use": "Dictation uses the OpenAI key you saved earlier.",
      closed: "The page was closed before a key was added.",
      later: "No key was added yet.",
    };
    for (const [n, [result, said]] of Object.entries(ends).entries()) {
      await e.say(ASK);
      const request = await answers(e.app, key(result));
      expect(request).toEqual({
        ...{ t: "app-settings.request", requestId: expect.any(String) },
        ...{ do: "open", setting: "speech_key", value: "openai", of: e.taskId },
      });
      const again = result === "refused" ? ` ${V.again}` : "";
      const text = `Tell the person: "${said} This is for Clawtrate on Studio."${again}`;
      expect(await e.said(n + 1)).toBe(
        ["in-use", "closed", "later", "refused"].includes(result)
          ? linked(e, text, "speech-key")
          : text,
      );
    }
    e.plays[ASK] = [openPage("elevenlabs")];
    await e.say(ASK);
    expect(await answers(e.app, key("works"))).toMatchObject({ value: "elevenlabs" });
    expect(await e.said(10)).toContain("Your ElevenLabs key works.");
    const { messages, requests } = await e.shownTo(e.app);
    expect((messages as Frame[]).filter(({ role }) => role === "system")).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("#8809: replacing a speech key names the requesting computer and links only to its service", async () => {
    const e = await engineWith({ [ASK]: [openPage("elevenlabs")] });
    const { device, id } = await e.pairDevice();
    await carriesKey(device);
    await e.say(ASK, device);
    await answers(device, key("in-use"));
    const said =
      'Tell the person: "Dictation uses the ElevenLabs key you saved earlier. This is for Clawtrate on Laptop."';
    expect(await e.said(1)).toBe(linked(e, said, "speech-key", id, "elevenlabs"));
    expect(askedEver(e.app)).toBe(false);
  });

  it("#8809: an older Voice app gets its own Updates link without asking a second app for a key", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    const { device, id } = await e.pairDevice();
    await carries(device);
    await e.say(ASK, device);
    expect(await e.said(1)).toBe(
      linked(e, "This version of Clawtrate on Laptop can't do this from the chat.", "updates", id),
    );
    expect([askedEver(device), askedEver(e.app)]).toEqual([false, false]);
  });

  it("#5132: an answer with anything beside its word is dropped whole, and no part of it is kept or told", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    const bad: Frame[] = [
      { key: { result: KEY, microphone: true } },
      { key: { result: "works", microphone: KEY } },
      { key: { result: "works", microphone: true, key: KEY } },
      { ...key("works"), note: KEY },
      { refused: KEY },
      { refused: "not-here", choices: [KEY] },
      { set: { from: { value: KEY, name: KEY }, to: { value: KEY, name: KEY } } },
      { settings: [{ setting: "theme", name: KEY }] },
    ];
    for (const [n, answer] of bad.entries()) {
      expect(checkedAppAnswer({ do: "open", setting: "speech_key" }, answer)).toBeUndefined();
      await e.say(ASK);
      await answers(e.app, answer);
      expect(await e.said(n + 1)).toBe(V.gone("Studio"));
    }
    const shown = JSON.stringify(await e.shownTo(e.app));
    await e.engine.close();
    const parts = Array.from({ length: KEY.length - 5 }, (_, at) => KEY.slice(at, at + 6));
    const kept = readdirSync(e.home, { recursive: true, withFileTypes: true })
      .filter((each) => each.isFile())
      .map((each) => readFileSync(join(each.parentPath, each.name), "latin1"));
    expect(kept.length).toBeGreaterThan(0);
    for (const text of [shown, ...kept])
      expect(parts.filter((part) => text.includes(part))).toEqual([]);
  });

  it("#5132: with no key in ten minutes the bot says so, and hears of none that comes later", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    await e.say(ASK);
    const { requestId } = await requestOf(e.app);
    e.clock.advance(KEY_LIMIT_MS - 1);
    expect((await e.shownTo(e.app)).turns).toMatchObject([{ status: "running" }]);
    e.clock.advance(1);
    expect(await e.said(1)).toBe(
      linked(
        e,
        'Tell the person: "Clawtrate did not confirm a new key before the wait ended. This is for Clawtrate on Studio."',
        "speech-key",
      ),
    );
    const late = { requestId, answer: key("works") };
    expect(await send(e.app, "call", "app-settings.answer", late)).toMatchObject({ ok: false });
    expect((await e.shownTo(e.app)).turns).toMatchObject([{ status: "finished" }]);
  });

  it("#5132: with Show microphone off, a key that dictation can use explains the hidden button, and no other end does", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    const all = [
      "works",
      "kept",
      "in-use",
      "refused",
      "unchecked",
      "no-credit",
      "not-allowed",
      "closed",
      "later",
    ];
    for (const [n, result] of all.entries()) {
      await e.say(ASK);
      await answers(e.app, key(result, false));
      const said = String(await e.said(n + 1));
      if (["in-use", "works", "kept"].includes(result))
        expect(said).toContain("The Dictate button is hidden because Show microphone is off.");
      else expect(said, result).not.toContain("Show microphone");
    }
  });

  it("#5132: a Stop, or something new from the person, ends the bot's wait", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    await e.say(ASK);
    const first = await requestOf(e.app);
    await e.say("Never mind");
    expect(await e.said(1)).toContain(V.wrote);
    const over = { requestId: first.requestId, answer: key("works") };
    expect(await send(e.app, "call", "app-settings.answer", over)).toMatchObject({ ok: false });

    await e.say(ASK);
    await requestOf(e.app);
    const { turns } = await e.shownTo(e.app);
    const { id: turnId } = (turns as Frame[]).find(({ status }) => status === "running")!;
    await send(e.app, "command", "turn.stop", { turnId });
    await e.said(2);
    expect((await e.shownTo(e.app)).turns).toMatchObject([
      { status: "finished" },
      { status: "stopped" },
    ]);
  });

  it("#5132: two chats that ask at once are two requests, each answered for itself", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carriesKey(e.app);
    const { botId } = e;
    const other = madeBy(await send(e.app, "command", "task.create", { botId, title: "Two" }));
    await e.say(ASK);
    const one = await requestOf(e.app);
    await e.say(ASK, e.app, other);
    const two = await requestOf(e.app);
    expect([one.of, two.of]).toEqual([e.taskId, other]);
    const answer = (of: Frame, result: string) =>
      send(e.app, "call", "app-settings.answer", { requestId: of.requestId, answer: key(result) });
    expect(await answer(two, "closed")).toMatchObject({ ok: true });
    expect(await e.said(1, other)).toContain("The page was closed");
    expect((await e.shownTo(e.app)).turns).toMatchObject([{ status: "running" }]);
    expect(await answer(one, "works")).toMatchObject({ ok: true });
    expect(await e.said(1)).toContain("Your OpenAI key works.");
  });

  it("#5132: an app that closes while the bot waits leaves it unknown, and one that opens later is asked nothing", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    const { device, credential } = await e.pairDevice();
    await carriesKey(device);
    await e.say(ASK, device);
    await requestOf(device);
    device.socket.close();
    expect(await e.said(1)).toBe(V.gone("Laptop"));
    const again = await e.welcomed(credential);
    await carriesKey(again);
    await e.shownTo(again);
    expect(askedEver(again)).toBe(false);
  });

  it("#5132: an iPhone, an older app and a computer that keeps no key each have their words, and show nothing", async () => {
    const e = await engineWith({ [ASK]: [openPage()] });
    await carries(e.app);
    await e.say(ASK);
    expect(await e.said(1)).toBe(linked(e, W.older("Studio"), "updates"));
    const { device } = await e.pairDevice("iPhone");
    await carriesKey(device);
    await e.say(ASK, device);
    expect(await e.said(2)).toBe('Tell the person: "Clawtrate keeps that key only on a Mac."');
    expect([askedEver(e.app), askedEver(device)]).toEqual([false, false]);
    const { device: pc } = await e.pairDevice("Desk PC");
    await carriesKey(pc);
    await e.say(ASK, pc);
    await answers(pc, { refused: "not-here" });
    expect(await e.said(3)).toBe(
      `Tell the person: "Speech services are unavailable. This is for Clawtrate on Desk PC."`,
    );
  });

  it("#5132: only the person's own words start it: a task the bot started itself asks no app", async () => {
    const e = await engineWith({
      "Start one": [
        tool("start", "start_task", { title: "Later", message: ASK, handoff: "background" }),
      ],
      [ASK]: [openPage()],
    });
    await carriesKey(e.app);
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
});
