// A bot lists, renames and removes the devices paired with its engine, and turns sharing off
// (#3873). Bots run on the scripted agent; the devices are sockets the test drives, and the engine's
// computer is a stand-in name. No phone, computer or account here is real.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { DEVICE_CALLS, type PairedDevice } from "../src/device-changes.ts";
import { PAIRED_LINES } from "../src/devices/paired-words.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import { runServe } from "../src/serve.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingCommand } from "../src/setting-changes.ts";
import { CHANGED, DECLINED } from "../src/tools/asking.ts";
import { COMPUTERS_WORDS } from "../src/tools/computers.ts";
import { DEVICE_WORDS, inviteSomeone, joinedTimes, listDevices } from "../src/tools/devices.ts";
import { ToolRefusal, type ToolContext } from "../src/tools/tool.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { callScope } from "../src/wire/scopes.ts";
import type { From } from "../src/turns/speaker.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import {
  connect,
  freePort,
  manualClock,
  markOwn,
  owner,
  SECRET,
  until,
  type Frame,
  type Peer,
} from "./socket.ts";

const LIST = "Which devices are paired?";
const RENAME = "Call it Work phone";
const REMOVE = "Remove it";
const OFF = "Turn sharing off";
const OPENS_DEVICES = "[Open Paired devices](clawtrate-setting:place/paired-devices/";
const DEVICE_SCOPES = ["read", "operate", "manage"];
const LINE_AFTER = "The task shows a line saying so";
const UNDOABLE = `${LINE_AFTER}, and the person can undo it.`;

const SIGNED_IN: AgentLook = {
  found: true,
  signedIn: true,
  models: [{ id: "model-1", name: "Model 1", isDefault: true, efforts: [], fast: false }],
};

const tool = (name: string, input: Frame = {}): ScriptStep => ({
  ...{ type: "tool", id: name, tool: name, input, tell: true },
});

let ids = 0;
async function send(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const own = `d-${++ids}`;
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

const cards = (shown: Frame) => shown.requests as Frame[];
const openCard = (shown: Frame) => cards(shown).find((each) => each.status === "open");
const messages = (shown: Frame, role: string) =>
  (shown.messages as Frame[]).filter((each) => each.role === role);
const replies = (shown: Frame) => messages(shown, "bot").map((each) => each.text);
const lines = (shown: Frame) => messages(shown, "system").map((each) => each.text);

/**
 * An engine on a computer called Studio with one bot, Ada, and her task, on the owner's app there.
 * Each turn calls the tool `plays` names for its message's text. `before` puts devices into the
 * record it opens on. `served`: the engine is one `clawtrate-engine serve` starts, whose owner's
 * credential no app is given; the test alone holds it, to pair and to look.
 */
async function engineWith(
  permissions = "full",
  before?: (record: EngineRecord, db: DatabaseSync) => void,
  served = false,
) {
  // The control socket's path has a limit, which macOS's own temporary folder nearly fills.
  const parent = process.platform === "darwin" ? "/tmp" : undefined;
  const personHome = tempDir("devices-", parent);
  const home = join(personHome, ".clawtrate-engine");
  mkdirSync(home, { mode: 0o700 });
  if (before !== undefined) {
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    before(record, db);
    db.close();
    record.close();
  }
  const plays: Record<string, ScriptStep[]> = {
    [LIST]: [tool("list_devices")],
    [RENAME]: [tool("rename_device", { device: "Phone", name: "Work phone" })],
    [REMOVE]: [tool("remove_device", { device: "Phone" })],
    [OFF]: [tool("turn_sharing_off")],
  };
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
  const clock = manualClock();
  const agents = new Map(KNOWN_AGENTS.map((kind) => [kind, adapter] as const));
  const computer = { host: "Studio.local", os: "darwin", arch: "arm64" };
  const start = async () => {
    if (!served) {
      const secret = { ownerSecret: SECRET, waitForYes: "always" as const };
      const engine = await startEngine({ home, env: {}, ...secret, clock, agents, computer });
      onTestFinished(() => engine.close());
      return engine.port;
    }
    const nothing = () => {
      throw new Error("nothing is started in a test");
    };
    const stop = new AbortController();
    const port = await freePort();
    const serving = await runServe({
      ...{ argv: ["--port", String(port)], env: {}, personHome, agents, computer },
      platform: process.platform,
      setUp: {
        home: personHome,
        platform: "linux",
        start: nothing,
        fetch: nothing,
        canRun: () => false,
      },
      stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
      stop: stop.signal,
      makeSecret: () => SECRET,
    });
    onTestFinished(async () => {
      stop.abort();
      await serving.closed;
    });
    return port;
  };
  const port = await start();
  /** An app of this release: it shows the cards only the owner may allow, whole. */
  const app = async (peer: Peer) => {
    const said = await send(peer, "call", "connection.understands", { t3Code: true });
    expect(said).toMatchObject({ ok: true });
    return peer;
  };
  const peer = await app(await owner(port));
  const bot = { name: "Ada", job: "Plans.", agent: "claude", permissions };
  const botId = madeBy(await send(peer, "command", "bot.create", bot));
  const shell = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const shown = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return shown;
  };
  const ready = (each: Frame) => each.id === botId && each.status === "ready";
  while (!((await shell()).bots as Frame[]).some(ready))
    await new Promise((resolve) => setTimeout(resolve, 5));
  const taskId = madeBy(await send(peer, "command", "task.create", { botId, title: "Chores" }));
  /** A device paired with a code, and its id; `mine` marks it as the owner's. */
  const pair = async (name = "Phone", mine = false) => {
    const { value } = await send(peer, "call", "device.code.create", {});
    const device = await connect(port);
    const pairing = { code: (value as Frame).code, name };
    device.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: pairing });
    const welcome = await device.next();
    expect(welcome).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
    const { id } = welcome.device as { id: string };
    if (mine) await markOwn(peer, device, id);
    return { device: await app(device), id };
  };
  let turns = 0;
  /** Says `text`, and what came of it once the turn it begins has ended. */
  const say = async (text: string, by: Peer = peer) => {
    turns += 1;
    expect(await send(by, "command", "message.send", { taskId, text })).toMatchObject({ ok: true });
  };
  const ended = () =>
    snapshotWhen(
      peer,
      taskId,
      (shown) =>
        (shown.turns as Frame[]).filter(({ status }) => status !== "running" && status !== "queued")
          .length >= turns,
    );
  /** The bot's last words once the turn `text` begins has ended. */
  const told = async (text: string, by?: Peer) => {
    await say(text, by);
    return replies(await ended()).at(-1);
  };
  /** The card up in the task, and what answers it with `optionId`. */
  const cardUp = async () => {
    const card = openCard(
      await snapshotWhen(peer, taskId, (each) => openCard(each) !== undefined),
    )!;
    const answer = (optionId: string, by: Peer = peer) => {
      const payload = { turnId: card.turnId, requestId: card.id, answer: { optionId } };
      return send(by, "command", "request.answer", payload);
    };
    return { card, answer };
  };
  const now = () => snapshotWhen(peer, taskId, () => true);
  /** Undoes the last line that has an Undo, or had one. */
  const undo = async (by: Peer = peer) => {
    const { change } = messages(await now(), "system").findLast((each) => each.change)!;
    return send(by, "command", "setting.undo", { changeId: (change as Frame).changeId });
  };
  /** The devices Paired devices in Settings shows. */
  const devices = async () =>
    (await send(peer, "read", "devices.list", {})).value as PairedDevice[];
  const paired = async () => (await devices()).map((each) => each.name);
  /** The task a routine's run made. */
  const otherTask = async () => {
    for (;;) {
      const other = ((await shell()).tasks as Frame[]).find(({ id }) => id !== taskId);
      if (other !== undefined) return { taskId: String(other.id) };
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const sharing = async () => ((await shell()).sharing as Frame).on;
  return {
    ...{ peer, botId, taskId, plays, clock },
    ...{ pair, say, ended, told, cardUp, now, undo, devices, paired, sharing, otherTask },
  };
}

describe("#3873: a bot's tools for the paired devices and sharing", () => {
  it("#3873: the list says what Paired devices shows of each, and no id or address", async () => {
    const e = await engineWith();
    expect(await e.told(LIST)).toBe(
      "No phones or computers are paired with Studio.\nSharing is off.\n" +
        "In Clawtrate, this chat can be read only on Studio.",
    );
    const phone = await e.pair("Phone");
    const laptop = await e.pair("Laptop", true);
    phone.device.socket.close();
    await phone.device.closed;
    const said = String(await e.told(LIST, laptop.device));
    expect(said.split("\n")).toEqual([
      expect.stringMatching(
        /^- Phone: last seen \w+ \d+, [\d:]+ [AP]M, joined \w+ \d+, [\d:]+ [AP]M$/u,
      ),
      expect.stringMatching(
        /^- Laptop: connected, joined \w+ \d+, [\d:]+ [AP]M, the person is writing from it$/u,
      ),
      "Sharing is on.",
      "In Clawtrate, this chat can be read only on Studio and the devices paired with it.",
    ]);
    for (const { id } of [phone, laptop]) expect(said).not.toContain(id.slice(-4));
    // Which one is marked isn't said to everyone who reads the chat.
    expect(said).not.toContain("mark");
    expect(cards(await e.now())).toEqual([]);
  });

  it("#9140: asked who can see a chat, a bot gets one sentence for it, and with a team its people", () => {
    expect(DEVICE_WORDS.seenBy("Studio", true, ["Sam", "Noor"])).toBe(
      "In Clawtrate, everyone in the team can read this chat: the owner, Sam, Noor.",
    );
    expect(listDevices.description).toContain(
      "or who can see this chat: then its last line is the whole answer",
    );
  });

  it("#3873: devices of one name are told apart as Paired devices tells them, with the time's zone", () => {
    const zone = new Date(2026, 11, 3)
      .toLocaleString("en-US", { timeZoneName: "short" })
      .split(" ")
      .at(-1);
    const at = (second: number) => new Date(2026, 11, 3, 17, 40, second).getTime();
    const each = (id: string, name: string, createdAt: number): PairedDevice => ({
      ...{ id, name, createdAt, lastSeenAt: 0, connected: true, settingsOnly: false },
    });
    const said = (...devices: PairedDevice[]) => [...joinedTimes(devices).values()];
    expect(said(each("a-0001", "Phone", at(1)), each("b-0002", "Laptop", at(1)))).toEqual([
      "Dec 3, 5:40 PM",
      "Dec 3, 5:40 PM",
    ]);
    expect(said(each("a-0001", "Phone", at(1)), each("b-0002", "phone", at(2)))).toEqual([
      `Dec 3, 5:40:01 PM ${zone}`,
      `Dec 3, 5:40:02 PM ${zone}`,
    ]);
    expect(said(each("a-0001", "Phone", at(1)), each("b-0002", "Phone", at(1)))).toEqual([
      `Dec 3, 5:40:01 PM ${zone} · ID ending 0001`,
      `Dec 3, 5:40:01 PM ${zone} · ID ending 0002`,
    ]);
  });

  it("#3873: a rename goes at once with a line, and Undo gives the old name back", async () => {
    const e = await engineWith();
    await e.pair();
    expect(await e.told(RENAME)).toBe(`Ada renamed Phone to Work phone. ${UNDOABLE}`);
    expect(await e.paired()).toEqual(["Work phone"]);
    expect(cards(await e.now())).toEqual([]);
    expect(lines(await e.now())).toEqual(["Ada renamed Phone to Work phone."]);
    expect(await e.undo()).toMatchObject({ ok: true });
    expect(await e.paired()).toEqual(["Phone"]);
    expect(messages(await e.now(), "system")).toMatchObject([
      { change: { undone: true, undoneText: "Work phone is called Phone again." } },
    ]);
    // Once.
    expect(await e.undo()).toMatchObject({ ok: false });
    expect(await e.paired()).toEqual(["Phone"]);
  });

  it("#3873: a rename that changes nothing leaves no line", async () => {
    const e = await engineWith();
    await e.pair("Work phone");
    e.plays[RENAME] = [
      tool("rename_device", { device: "work phone", name: " Work phone " }),
      tool("rename_device", { device: "Work phone", name: "two\nlines" }),
      tool("rename_device", { device: "Tablet", name: "Other" }),
    ];
    await e.say(RENAME);
    const shown = await e.ended();
    expect(replies(shown)).toEqual([
      DEVICE_WORDS.sameName("Work phone"),
      DEVICE_WORDS.badName,
      "No paired device is called Tablet. Nothing was changed. They are: Work phone.",
    ]);
    expect(lines(shown)).toEqual([]);
  });

  it("#3873: Undo of a rename is refused once the device is renamed again, by a bot or a person", async () => {
    const e = await engineWith();
    const { id } = await e.pair();
    await e.told(RENAME);
    e.plays[RENAME] = [tool("rename_device", { device: "Work phone", name: "Desk phone" })];
    await e.told(RENAME);
    const changeOf = (shown: Frame, n: number) => messages(shown, "system")[n]!.change as Frame;
    const [older, newer] = [changeOf(await e.now(), 0), changeOf(await e.now(), 1)];
    expect(older.replacedBy).toBe(newer.changeId);
    const back = (changeId: unknown) => send(e.peer, "command", "setting.undo", { changeId });
    const refused = { ok: false, reason: SETTING_CHANGE_CHANGED_SINCE };
    expect(await back(older.changeId)).toMatchObject(refused);
    // The person names it: the newer line has no Undo from then on, also with the same name again.
    for (const name of ["Mine", "Desk phone"])
      expect(await send(e.peer, "call", "device.rename", { deviceId: id, name })).toMatchObject({
        ok: true,
      });
    expect(changeOf(await e.now(), 1).replacedBy).toEqual(expect.any(String));
    expect(await back(newer.changeId)).toMatchObject(refused);
    expect(await e.paired()).toEqual(["Desk phone"]);
  });

  it("#3873: Undo of a rename is refused once the device isn't paired", async () => {
    const e = await engineWith();
    const { id } = await e.pair();
    await e.told(RENAME);
    await send(e.peer, "call", "device.revoke", { deviceId: id });
    expect(await e.undo()).toMatchObject({
      ok: false,
      reason: "That device isn't paired any more, so there's nothing to undo.",
    });
  });

  it("#3873: with two devices of one name the bot asks which, by when each joined", async () => {
    const e = await engineWith();
    const first = await e.pair();
    e.clock.jump(120_000);
    const second = await e.pair();
    const joined = joinedTimes(await e.devices());
    for (const text of [RENAME, REMOVE]) {
      const said = String(await e.told(text));
      expect(said).toMatch(/^More than one paired device is called Phone\. Nothing was changed\./u);
      for (const { id } of [first, second]) expect(said).toContain(`${joined.get(id)} (connected)`);
    }
    expect(cards(await e.now())).toEqual([]);
    e.plays[RENAME] = [
      tool("rename_device", {
        ...{ device: "Phone", name: "Work phone", joined: `joined ${joined.get(second.id)}` },
      }),
    ];
    await e.told(RENAME);
    const after = await e.devices();
    expect(after.find((each) => each.id === second.id)!.name).toBe("Work phone");
    expect(after.find((each) => each.id === first.id)!.name).toBe("Phone");
  });

  it("#3873: removing a device always asks, in the words its own Remove has, and leaves no Undo", async () => {
    const e = await engineWith("full");
    const phone = await e.pair();
    await e.pair("Laptop");
    await e.say(REMOVE);
    const { card, answer } = await e.cardUp();
    expect(card).toMatchObject({ kind: "approval", byOwner: true });
    expect((card.options as Frame[]).map(({ label }) => label)).toEqual(["Allow", "Don't allow"]);
    expect(card.prompt).toBe(
      "Remove Phone?\nPhone will no longer open the bots on Studio. To use it again, pair it with a new code.",
    );
    expect(await e.paired()).toHaveLength(2);
    // A device nobody marked can't allow it, the one it is about included.
    expect(await answer("allow_once", phone.device)).toMatchObject({ ok: false });
    expect(await answer("allow_once")).toMatchObject({ ok: true });
    const shown = await e.ended();
    expect(replies(shown)).toEqual([`Ada removed Phone from your paired devices. ${LINE_AFTER}.`]);
    expect(lines(shown)).toEqual(["Ada removed Phone from your paired devices."]);
    expect(await e.paired()).toEqual(["Laptop"]);
    await phone.device.closed;
    expect(await e.undo()).toMatchObject({ ok: false });
  });

  it("#3873: the card says the person writes from the device, by its name, and the line outlives its connection", async () => {
    const e = await engineWith();
    const { device } = await e.pair("Phone", true);
    await e.say(REMOVE, device);
    const { card, answer } = await e.cardUp();
    expect(card.prompt).toBe(
      "Remove Phone?\nPhone will no longer open the bots on Studio. To use it again, pair it with a new code. " +
        "You're writing from Phone.",
    );
    // Marked as the owner's, it may allow it itself, and loses its connection by that.
    await answer("allow_once", device).catch(() => undefined);
    await device.closed;
    const shown = await e.ended();
    expect(replies(shown)).toEqual([`Ada removed Phone from your paired devices. ${LINE_AFTER}.`]);
    const back = await e.pair("Phone");
    expect(lines(await snapshotWhen(back.device, e.taskId, () => true))).toEqual([
      "Ada removed Phone from your paired devices.",
    ]);
  });

  it("#3873: the card says when the device is the last that could let this app back in", async () => {
    const e = await engineWith();
    const { device } = await e.pair("Laptop", true);
    expect(await send(device, "call", "device.here", { here: true })).toMatchObject({ ok: true });
    await e.pair("Phone");
    const warned = async (by: Peer) => {
      await e.say(REMOVE, by);
      const { card, answer } = await e.cardUp();
      await answer("decline");
      await e.ended();
      return String(card.prompt).includes(PAIRED_LINES.removeLastOther("Studio"));
    };
    expect(await warned(device)).toBe(true);
    // Not for the owner's app on that computer, which needs no yes, nor with another one left.
    expect(await warned(e.peer)).toBe(false);
    await e.pair("Tablet");
    expect(await warned(device)).toBe(false);
  });

  it("#3873: declined, or with the device renamed or gone while the card was up, nothing is removed", async () => {
    const e = await engineWith();
    const { id } = await e.pair();
    await e.pair("Laptop");
    await e.say(REMOVE);
    await (await e.cardUp()).answer("decline");
    expect(replies(await e.ended()).at(-1)).toBe(DECLINED);

    await e.say(REMOVE);
    const renamed = await e.cardUp();
    await send(e.peer, "call", "device.rename", { deviceId: id, name: "Tablet" });
    await renamed.answer("allow_once");
    expect(replies(await e.ended()).at(-1)).toBe(CHANGED);
    expect(await e.paired()).toHaveLength(2);

    await send(e.peer, "call", "device.rename", { deviceId: id, name: "Phone" });
    await e.say(REMOVE);
    const gone = await e.cardUp();
    await send(e.peer, "call", "device.revoke", { deviceId: id });
    // Another phone of that name is not the one the card named.
    await e.pair("Phone");
    await gone.answer("allow_once");
    const shown = await e.ended();
    expect(replies(shown).at(-1)).toBe("Phone isn't paired any more. Nothing was changed.");
    expect((await e.paired()).sort()).toEqual(["Laptop", "Phone"]);
    expect(lines(shown)).toEqual([]);
  });

  it("#3873: turning sharing off asks, names every device it ends, and only the owner's app on that computer allows it", async () => {
    const e = await engineWith();
    const { device } = await e.pair("Phone", true);
    await e.pair("Laptop");
    await e.say(OFF, device);
    const { card, answer } = await e.cardUp();
    expect(card).toMatchObject({ kind: "approval", ownerOnly: true });
    expect(card.prompt).toBe(
      "Turn off sharing?\nEvery phone and other app is removed, and Studio can no longer be reached from them. " +
        "Each needs a new setup code afterwards. Paired now: Phone and Laptop. You're writing from Phone.",
    );
    expect(await answer("allow_once", device)).toMatchObject({ ok: false });
    expect(await e.sharing()).toBe(true);
    expect(await answer("allow_once")).toMatchObject({ ok: true });
    await device.closed;
    // The run goes on without the device that asked, and its line is there when it is paired again.
    const shown = await e.ended();
    expect(replies(shown)).toEqual([
      `Ada turned off sharing. Your other devices are no longer paired. Sharing is off. ${LINE_AFTER}.`,
    ]);
    expect(await e.sharing()).toBe(false);
    expect(await e.paired()).toEqual([]);
    expect(await e.undo()).toMatchObject({ ok: false });
    const back = await e.pair("Phone");
    const seen = await snapshotWhen(back.device, e.taskId, () => true);
    expect(lines(seen)).toEqual([
      "Ada turned off sharing. Your other devices are no longer paired.",
    ]);
    expect(replies(seen)).toEqual(replies(shown));
  });

  it("#3873: sharing stays on when declined or when another device joined meanwhile, and off is said with no card", async () => {
    const e = await engineWith();
    expect(await e.told(OFF)).toBe(DEVICE_WORDS.offAlready);
    await e.pair();
    await e.say(OFF);
    await (await e.cardUp()).answer("decline");
    expect(replies(await e.ended()).at(-1)).toBe(DECLINED);
    await e.say(OFF);
    const { answer } = await e.cardUp();
    await e.pair("Laptop");
    await answer("allow_once");
    const shown = await e.ended();
    expect(replies(shown).at(-1)).toBe(CHANGED);
    expect(await e.sharing()).toBe(true);
    expect(lines(shown)).toEqual([]);
    expect(cards(shown)).toHaveLength(2);
  });

  it("#3873: the sharing card also names the computers that stop running bots", async () => {
    const e = await engineWith("full", (record, db) => {
      addDevice(record, db, null, ["work"]);
      db.exec("UPDATE devices SET name = 'mini-2', host = 'mini-2'");
    });
    expect(await e.told(LIST)).not.toContain("mini-2");
    await e.say(OFF);
    const { card, answer } = await e.cardUp();
    expect(card.prompt).toContain(
      "No phone or other app is paired now. mini-2 no longer runs bots for Studio.",
    );
    await answer("decline");
    await e.ended();
  });

  it("#3873: the sharing card counts devices past three and has every name to open", async () => {
    const e = await engineWith();
    for (const name of ["Phone", "Laptop", "Tablet", "Old phone"]) await e.pair(name);
    await e.say(OFF);
    const { card, answer } = await e.cardUp();
    const listed = await e.paired();
    expect(card.prompt).toContain(`Paired now: ${listed[0]}, ${listed[1]} and 2 more.`);
    expect(String(card.text).split("\n")).toEqual(listed);
    await answer("decline");
    await e.ended();
  });

  it("#3873: only the owner's own words start any of it", async () => {
    const e = await engineWith();
    const { device } = await e.pair();
    for (const text of [LIST, RENAME, REMOVE, OFF])
      expect(await e.told(text, device), text).toBe(COMPUTERS_WORDS.notTheOwner("Studio", false));
    expect(await e.paired()).toEqual(["Phone"]);
    expect(await e.sharing()).toBe(true);
    expect(cards(await e.now())).toEqual([]);
  });

  it("#9252: an engine no app holds the owner's credential of puts up no card for sharing, sends nobody to Terminal and offers the paired devices", async () => {
    const e = await engineWith("full", undefined, true);
    const { device } = await e.pair("Laptop", true);
    const said = String(await e.told(OFF, device));
    expect(said).toContain(
      "Clawtrate runs in the background on Studio, and the app can't turn sharing off there. Nothing " +
        "was changed. You can remove each paired phone and app instead. Each then needs a new setup " +
        "code to come back.",
    );
    expect(said).toContain(OPENS_DEVICES);
    expect(said).not.toMatch(/Terminal|clawtrate-engine/);
    const shown = await e.now();
    expect(cards(shown)).toEqual([]);
    expect(lines(shown)).toEqual([]);
    expect(await e.sharing()).toBe(true);
    // The other cards are for a device marked as the owner's too, so they still go up there.
    await e.pair("Phone");
    await e.say(REMOVE, device);
    expect(await (await e.cardUp()).answer("allow_once", device)).toMatchObject({ ok: true });
    await e.ended();
    expect(await e.paired()).toEqual(["Laptop"]);
  });

  it("#3873: a routine's run is refused all four tools and asks nothing", async () => {
    const e = await engineWith();
    await e.pair();
    const DAILY = "Look after my devices";
    e.plays[DAILY] = [LIST, RENAME, REMOVE, OFF].flatMap((text) => e.plays[text]!);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: e.botId, name: "Morning", text: DAILY, schedule };
    const checkInId = madeBy(await send(e.peer, "command", "checkin.create", routine));
    expect(await send(e.peer, "command", "checkin.run", { checkInId })).toMatchObject({ ok: true });
    const { taskId } = await e.otherTask();
    const shown = await snapshotWhen(e.peer, taskId, (each) =>
      (each.turns as Frame[]).some(({ status }) => status !== "running" && status !== "queued"),
    );
    expect(replies(shown)).toEqual(Array(4).fill(COMPUTERS_WORDS.notAsked));
    expect(cards(shown)).toEqual([]);
    expect(await e.paired()).toEqual(["Phone"]);
    expect(await e.sharing()).toBe(true);
  });

  it.each([RENAME, REMOVE, OFF])(
    "#3873: %s: allowed after an unmarked device's message joined the run, nothing changes",
    async (text) => {
      const e = await engineWith("ask");
      await e.pair();
      const { device } = await e.pair("Tablet");
      await e.say(text);
      const { answer } = await e.cardUp();
      const joins = { taskId: e.taskId, text: "Yes, do it" };
      expect(await send(device, "command", "message.send", joins)).toMatchObject({ ok: true });
      expect(await answer("allow_once")).toMatchObject({ ok: true });
      const shown = await e.ended();
      expect(replies(shown)[0]).toBe(COMPUTERS_WORDS.notTheOwner("Studio", false));
      expect(lines(shown)).toEqual([]);
      expect(await e.paired()).toEqual(["Phone", "Tablet"]);
      expect(await e.sharing()).toBe(true);
    },
  );

  it("#3873: a rename allowed after the person renamed or removed the device changes nothing", async () => {
    const e = await engineWith("ask");
    const { id } = await e.pair();
    await e.say(RENAME);
    const renamed = await e.cardUp();
    await send(e.peer, "call", "device.rename", { deviceId: id, name: "Tablet" });
    await renamed.answer("allow_once");
    expect(replies(await e.ended()).at(-1)).toBe(CHANGED);
    expect(await e.paired()).toEqual(["Tablet"]);

    await send(e.peer, "call", "device.rename", { deviceId: id, name: "Phone" });
    await e.say(RENAME);
    const gone = await e.cardUp();
    await send(e.peer, "call", "device.revoke", { deviceId: id });
    await gone.answer("allow_once");
    const shown = await e.ended();
    expect(replies(shown).at(-1)).toBe(DEVICE_WORDS.gone("Phone"));
    expect(lines(shown)).toEqual([]);
  });

  it("#3873: a bot that asks first has a card for a rename too", async () => {
    const e = await engineWith("ask");
    await e.pair();
    await e.say(RENAME);
    const { card, answer } = await e.cardUp();
    expect(card).toMatchObject({ prompt: "Rename Phone to Work phone?", byOwner: true });
    expect(await e.paired()).toEqual(["Phone"]);
    await answer("allow_once");
    await e.ended();
    expect(await e.paired()).toEqual(["Work phone"]);
  });

  it("#3873: a device only Settings changes is never named, changed or ended by a bot", async () => {
    const e = await engineWith("full", (record, db) => {
      addPerson(db);
      addDevice(record, db, "sam", ["read", "operate"]);
    });
    const said = String(await e.told(LIST));
    expect(said).not.toContain("Phone");
    expect(said).toContain(DEVICE_WORDS.moreInSettings);
    // Each refusal has the button that opens where the person changes it.
    for (const text of [RENAME, REMOVE]) {
      const refused = String(await e.told(text));
      expect(refused).toContain(DEVICE_WORDS.settingsOnly("Phone"));
      expect(refused).toContain(OPENS_DEVICES);
    }
    const off = String(await e.told(OFF));
    expect(off).toContain(DEVICE_WORDS.sharingSettingsOnly("Studio"));
    expect(off).toContain("[Open this computer](clawtrate-setting:place/current-computer/");
    expect(cards(await e.now())).toEqual([]);
    expect(await e.paired()).toEqual(["Phone"]);
  });

  it("#3873: each card needs the right of the person's own button, and no client writes a line", async () => {
    expect(Object.keys(DEVICE_CALLS).map((key) => callScope(settingCommand(`${key}:x`)!))).toEqual([
      "manage",
      "manage",
      "owner",
    ]);
    const e = await engineWith();
    const { id } = await e.pair();
    const forged = { botId: e.botId, taskId: e.taskId, setting: "device-name", of: id };
    for (const kind of ["device.changed.bot", "device.renamed"])
      expect(await send(e.peer, "command", kind, { ...forged, deviceId: id }), kind).toMatchObject({
        ...{ ok: false, reason: "unknown command" },
      });
  });
});

it("#9115: asked to let someone use the bots, a bot shows the button for Invite, a Member is told who can, and a build without it says so", () => {
  const path = recordPath();
  const record = testRecord(path);
  const from = { allowed: "owner", owner: true } as const;
  let n = 0;
  const commit = (kind: string, payload: Frame, by: From = from) =>
    record.commit({ id: `i-${++n}`, kind, payload, at: 1000 + n, from: by });
  const taskId = String(commit("task.create", { botId: "bot-1" }).events[0]?.taskId);
  const asked = (people: boolean, by?: From) => {
    commit("message.send", { taskId, text: "Let my wife use you" }, by);
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    commit("turn.begin", { turnId });
    const signal = new AbortController().signal;
    const bot = { record, taskId, botId: "bot-1", turnId };
    const context = { ...bot, people, signal } as unknown as ToolContext;
    try {
      return inviteSomeone.run({}, context);
    } catch (error) {
      if (!(error instanceof ToolRefusal)) throw error;
      return { refused: error.message };
    } finally {
      commit("turn.end", { turnId, status: "finished" });
    }
  };
  expect(asked(true)).toEqual({ text: DEVICE_WORDS.invite, setting: { place: "invite" } });
  expect(asked(false)).toBe(DEVICE_WORDS.noPeople);
  const db = new DatabaseSync(path);
  addPerson(db);
  db.close();
  expect(asked(true, { allowed: "operate", owner: false, person: "sam" })).toEqual({
    refused: DEVICE_WORDS.noInvite,
  });
});
