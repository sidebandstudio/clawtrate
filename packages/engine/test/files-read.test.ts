// Which of the files a person gave a bot its turn read (#3867), kept on the item that read it: only
// what the agent's program said it read, and only while the file at that path is the one the person
// gave. First the check of the paths alone, then whole turns on an engine whose bot runs on the
// scripted agent.
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { linkSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { addReferenceFile, givenFilesRead } from "../src/bots/references.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

const TRIP = "Harbour Line departs at 9:15 AM from platform 4.\n";

/** A bot's folder with two files the person gave it, and which of them a call of `paths` read. */
function given() {
  const root = realpathSync(tempDir("files-read-"));
  const folder = join(root, "otto");
  mkdirSync(folder);
  const files = ["seat.txt", "trip.txt"].map((name, i) => ({
    name,
    addedAt: i + 1,
    ...addReferenceFile(folder, name, `${name}: ${TRIP}`, []),
  }));
  const read = (...paths: string[]) =>
    givenFilesRead({ folder, real: realpathSync(folder) }, paths, files).map((each) => each.name);
  return { root, folder, at: (name: string) => join(folder, "references", name), read };
}

describe("the path a program says it read", () => {
  it("#3867: is a given file by its whole path or its path in the bot's folder, each once, in the order read", () => {
    const { at, read } = given();
    expect(read("references/trip.txt")).toEqual(["trip.txt"]);
    expect(read(at("trip.txt"), "references/seat.txt", "./references/trip.txt")).toEqual([
      "trip.txt",
      "seat.txt",
    ]);
  });

  it("#3867: is one through the bot's folder with the links on its way resolved, as a program names it", () => {
    const { root, folder } = given();
    symlinkSync(root, join(root, "linked"));
    const linked = join(root, "linked", "otto");
    const files = [
      { name: "extra.txt", addedAt: 3, ...addReferenceFile(folder, "extra.txt", TRIP, []) },
    ];
    const bot = { folder: linked, real: folder };
    const path = join(folder, "references", "extra.txt");
    for (const each of [path, join(linked, "references", "extra.txt"), "references/extra.txt"])
      expect(givenFilesRead(bot, [each], files), each).toEqual([{ name: "extra.txt", addedAt: 3 }]);
  });

  it("#3867: is no given file when it is a link to one, in the folder or outside it", () => {
    const { folder, at, read } = given();
    symlinkSync(at("trip.txt"), join(folder, "references", "link.txt"));
    symlinkSync(at("trip.txt"), join(folder, "trip.txt"));
    expect(read("references/link.txt", "trip.txt", join(folder, "trip.txt"))).toEqual([]);
  });

  it("#3867: is no given file when a link stands in its place, or it has a second name", () => {
    const { folder, at, read } = given();
    const elsewhere = join(folder, "copy.txt");
    writeFileSync(elsewhere, `trip.txt: ${TRIP}`);
    rmSync(at("trip.txt"));
    symlinkSync(elsewhere, at("trip.txt"));
    linkSync(at("seat.txt"), join(folder, "seat-too.txt"));
    expect(read("references/trip.txt", "references/seat.txt", "seat-too.txt")).toEqual([]);
  });

  it("#3867: is no given file when it only has its name, elsewhere in the bot's folder or outside it", () => {
    const { root, folder, read } = given();
    const others = [
      join(folder, "notes"),
      join(root, "pip", "references"),
      join(folder, "references", "old"),
    ];
    for (const other of others) {
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, "trip.txt"), `trip.txt: ${TRIP}`);
    }
    expect(read("notes/trip.txt", ...others.map((other) => join(other, "trip.txt")))).toEqual([]);
  });

  it("#3867: is no given file when it goes up on its way, which a link could lead elsewhere", () => {
    const { root, folder, read } = given();
    mkdirSync(join(root, "elsewhere", "inner"), { recursive: true });
    symlinkSync(join(root, "elsewhere", "inner"), join(folder, "way"));
    expect(read("way/../references/trip.txt", `${folder}/../otto/references/trip.txt`)).toEqual([]);
  });

  it("#3867: is no given file once the file there isn't what the person gave, or is gone", () => {
    const { at, read } = given();
    writeFileSync(at("trip.txt"), `trip.txt: ${TRIP.replace("9:15", "9:45")}`);
    rmSync(at("seat.txt"));
    expect(read("references/trip.txt", "references/seat.txt")).toEqual([]);
  });
});

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
let ids = 0;
async function send(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `r-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"));
}

const work = (
  id: string,
  title: string,
  more: Partial<Extract<ScriptStep, { type: "work" }>> = {},
): ScriptStep => ({ type: "work", id, kind: "tool_call", title, ...more });

/**
 * An engine whose bot Otto was given `trip.txt`, each turn playing the script its message names. A
 * script's pause waits until `release`; `paused` resolves once one waits.
 */
async function otto(plays: Record<string, ScriptStep[]>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let waits = () => {};
  const paused = new Promise<void>((resolve) => (waits = resolve));
  const clock = {
    sleep: () => {
      waits();
      return held;
    },
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, clock }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(plays[turn.text] ?? [{ type: "say", pieces: ["Noted."] }]);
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
    home: join(tempDir("engine-files-read-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["claude", adapter]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const create = { name: "Otto", job: "Plans trips.", agent: "claude" };
  const botId = ((await send(peer, "command", "bot.create", create)).made as string[])[0]!;
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const task = await send(peer, "command", "task.create", { botId, title: "Trip" });
  const taskId = (task.made as string[])[0]!;
  const give = async (name: string, text = TRIP) => {
    expect(await send(peer, "call", "bot.reference.add", { botId, name, text })).not.toHaveProperty(
      "refused",
    );
    const { value } = await send(peer, "read", "bot.references", { botId });
    return (value as { files: { name: string; addedAt: number }[] }).files.find(
      (each) => each.name === name,
    )!.addedAt;
  };
  const addedAt = await give("trip.txt");
  let sent = 0;
  const say = async (text: string) => {
    sent += 1;
    await send(peer, "command", "message.send", { taskId, text });
  };
  /** The task's items once every turn sent has ended. */
  const items = async () => {
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(
        peer,
        (each) => each.t === "task.snapshot" && each.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      const ended = (shown.turns as Frame[]).filter((turn) => turn.status === "finished");
      if (ended.length >= sent) return shown.items as Frame[];
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const turn = async (text: string) => {
    await say(text);
    return items();
  };
  return { peer, botId, addedAt, give, say, items, turn, paused, release };
}

const TRIP_PATH = "references/trip.txt";

describe("a turn that reads what the person gave", () => {
  it("#3867: keeps the file, by its name and when it was given, on the item that read it, and on nothing else", async () => {
    const e = await otto({
      "When does it leave?": [
        work("r1", "Read", { detail: TRIP_PATH, reads: [TRIP_PATH] }),
        work("r1", "Read", { detail: TRIP_PATH, reads: [TRIP_PATH], status: "completed" }),
        work("s1", "Grep", { detail: "platform", status: "completed" }),
        { type: "say", pieces: ["At 9:15."] },
      ],
    });
    const items = await e.turn("When does it leave?");
    expect(items.map((item) => [item.id, item.filesRead])).toEqual([
      ["r1", [{ name: "trip.txt", addedAt: e.addedAt }]],
      ["s1", undefined],
    ]);
  });

  it("#3867: keeps nothing for a read that failed, never ended, or that the program didn't name", async () => {
    const e = await otto({
      "When does it leave?": [
        work("failed", "Read", { detail: TRIP_PATH, reads: [TRIP_PATH], status: "failed" }),
        work("open", "Read", { detail: TRIP_PATH, reads: [TRIP_PATH] }),
        // What it was on says so, but the program didn't say it is a read.
        work("unsaid", "Read", { detail: TRIP_PATH, status: "completed" }),
        { type: "say", pieces: ["I read trip.txt: at 9:15."] },
      ],
    });
    for (const item of await e.turn("When does it leave?"))
      expect(item, String(item.id)).not.toHaveProperty("filesRead");
  });

  it("#3867: keeps nothing for a file given again under the name while it was being read", async () => {
    const e = await otto({
      "When does it leave?": [
        work("r1", "Read", { reads: [TRIP_PATH] }),
        { type: "pause", ms: 1 },
        work("r1", "Read", { reads: [TRIP_PATH], status: "completed" }),
        { type: "say", pieces: ["At 9:15."] },
      ],
      "And now?": [
        work("r2", "Read", { reads: [TRIP_PATH] }),
        work("r2", "Read", { reads: [TRIP_PATH], status: "completed" }),
        { type: "say", pieces: ["At noon."] },
      ],
    });
    await e.say("When does it leave?");
    await e.paused;
    // The read began before this file was given: what it read was the one before.
    await send(e.peer, "call", "bot.reference.remove", { botId: e.botId, name: "trip.txt" });
    const later = await e.give("trip.txt", "Leaves at noon.\n");
    expect(later).toBeGreaterThan(e.addedAt);
    e.release();
    expect((await e.items())[0]).not.toHaveProperty("filesRead");
    const items = await e.turn("And now?");
    expect(items.at(-1)).toMatchObject({ filesRead: [{ name: "trip.txt", addedAt: later }] });
  });

  it("#4472: keeps nothing for a file given during the turn when the read was never reported running", async () => {
    const e = await otto({
      "When does it leave?": [
        { type: "pause", ms: 1 },
        work("r1", "Read", { reads: [TRIP_PATH], status: "completed" }),
        { type: "say", pieces: ["At 9:15."] },
      ],
    });
    await e.say("When does it leave?");
    await e.paused;
    // The read may have begun with the turn, before this file was given.
    await send(e.peer, "call", "bot.reference.remove", { botId: e.botId, name: "trip.txt" });
    expect(await e.give("trip.txt", "Leaves at noon.\n")).toBeGreaterThan(e.addedAt);
    e.release();
    expect((await e.items())[0]).not.toHaveProperty("filesRead");
  });
});

describe("how a file an answer read stands now", () => {
  it("#3867: is answered for the files named alone, to anyone who may read, and refused for a list that is none", async () => {
    const e = await otto({});
    const seat = await e.give("seat.txt", "14C\n");
    const check = (names: unknown) =>
      send(e.peer, "read", "bot.references.check", { botId: e.botId, names });
    expect((await check(["seat.txt", "never.txt"])).value).toEqual({
      files: [{ name: "seat.txt", addedAt: seat, now: "here" }],
    });
    await send(e.peer, "call", "bot.reference.remove", { botId: e.botId, name: "seat.txt" });
    expect((await check(["seat.txt", "trip.txt"])).value).toEqual({
      files: [{ name: "trip.txt", addedAt: e.addedAt, now: "here" }],
    });
    for (const names of [undefined, "trip.txt", [1], Array.from({ length: 51 }, () => "a.txt")])
      expect(await check(names)).toMatchObject({ ok: false });
  });
});
