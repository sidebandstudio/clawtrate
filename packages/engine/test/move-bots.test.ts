// Moving this computer's own bots to the engine it joined as a machine (#2535): this computer's
// engine, its `work` and the home, each in a temporary home of its own, with the scripted agent.
import type * as nodeFs from "node:fs";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type OpenSessionInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { MOVE_LOST, MOVE_NOT_ALLOWED, MOVE_NOT_JOINED, type OwnBots } from "../src/move.ts";
import { noSubscriptionLine } from "../src/turns/commands.ts";
import { joinHome, readWork, setWork, startWork } from "../src/work.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

// The switch is read again as each of the home's frames comes; with no watcher, only then.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof nodeFs>()),
  watch: () => {
    throw new Error("no watcher here");
  },
}));

const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(peer, (each) => each.t === "answer" && each.id === id);
  return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
}

async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function shellNow(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (frame) => frame.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  return shell as Frame & {
    bots: { id: string; name: string; status: string; subscription: string; permissions: string }[];
    tasks: { id: string; botId: string; title: string; isMain: boolean }[];
  };
}

async function messagesOf(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  const shown = await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  );
  peer.send({ t: "unfollow", stream: "task", taskId });
  return (shown.messages as { role: string; text: string }[]).map(({ role, text }) => ({
    role,
    text,
  }));
}

const routinesOf = async (peer: Peer, botId: string) =>
  (
    (await ask(peer, "read", "checkins.list", { botId })).value as {
      checkIns: { name: string; enabled: boolean }[];
    }
  ).checkIns.map(({ name, enabled }) => ({ name, enabled }));

/** An agent whose every session answers `text` once; each session's input is kept. */
function answering(text: string, opened: OpenSessionInput[] = []): AgentAdapter {
  const program = () =>
    new ScriptedAgent({
      turns: [[{ type: "say", pieces: [text] }]],
      capabilities: { permissionModes: ["read-only", "ask", "auto-edit", "full-access"] },
    });
  return {
    kind: "scripted",
    capabilities: () => program().capabilities(),
    look: async () => ({ found: true, signedIn: true }),
    openSession: (input) => {
      opened.push(input);
      return program().openSession(input);
    },
  };
}

async function readyBot(peer: Peer, name: string): Promise<string> {
  const made = await command(peer, "bot.create", { name, job: "Helps.", agent: "codex" });
  const botId = (made.made as string[])[0]!;
  await settle(async () =>
    expect((await shellNow(peer)).bots).toContainEqual(
      expect.objectContaining({ id: botId, status: "ready" }),
    ),
  );
  return botId;
}

async function writeMemory(peer: Peer, botId: string, text: string) {
  const { hash } = (await ask(peer, "read", "bot.file", { botId, name: "MEMORY.md" })).value as {
    hash: string;
  };
  const written = await ask(peer, "call", "bot.file.write", {
    botId,
    name: "MEMORY.md",
    text,
    hash,
  });
  expect(written).toMatchObject({ value: expect.anything() });
}

/**
 * This computer's engine with Wren, who has a chat, a task, memory and a routine, and Otto, who
 * stays; and a home with remote turns on. `joined` joins this computer's `work` to the home.
 */
async function thisComputerAndHome(options: { joined: boolean }) {
  const start = async (home: string, more: { remoteTurns?: boolean } = {}) => {
    const running = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", answering("Noted.")]]),
      env: {},
      ...more,
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const macHome = join(tempDir("move-mac-"), "home");
  const homeHome = join(tempDir("move-home-"), "home");
  const mac = await start(macHome);
  const home = await start(homeHome, { remoteTurns: true });

  const wren = await readyBot(mac.me, "Wren");
  const otto = await readyBot(mac.me, "Otto");
  const main = (await shellNow(mac.me)).tasks.find((task) => task.botId === wren && task.isMain)!;
  expect(
    await command(mac.me, "message.send", { taskId: main.id, text: "Remember the plan." }),
  ).toMatchObject({ ok: true });
  await settle(async () =>
    expect(await messagesOf(mac.me, main.id)).toEqual([
      { role: "person", text: "Remember the plan." },
      { role: "bot", text: "Noted." },
    ]),
  );
  expect(await command(mac.me, "task.create", { botId: wren, title: "Launch" })).toMatchObject({
    ok: true,
  });
  await writeMemory(mac.me, wren, "The launch is on Friday.");
  await writeMemory(mac.me, otto, "Otto's own secret.");
  const routine = await command(mac.me, "checkin.create", {
    botId: wren,
    name: "Morning",
    text: "Plan the day.",
    schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
  });
  expect(routine).toMatchObject({ ok: true });
  // A file the bot made as it worked, in its own folder here.
  writeFileSync(join(macHome, "bots", wren, "notes.txt"), "Draft.");

  const work = join(tempDir("move-work-"), "work");
  setWork(work, { on: true });
  let machineId: string | undefined;
  if (options.joined) {
    const code = await ask(home.me, "call", "machine.code.create");
    await joinHome(
      work,
      { address: `ws://127.0.0.1:${home.running.port}`, engineId: home.running.engineId },
      (code.value as { code: string }).code,
      "This Mac",
    );
    machineId = readWork(work).home!.id;
  }
  const atWork: OpenSessionInput[] = [];
  const startLink = (own: OwnBots = mac.running.own!) => {
    const stop = new AbortController();
    const running = startWork({
      home: work,
      agents: new Map([["codex", answering("On this Mac.", atWork)]]),
      env: { PATH: "/usr/bin", HOME: "/machine/own" },
      signal: stop.signal,
      own,
    });
    onTestFinished(async () => {
      stop.abort();
      await running.done;
    });
    return { running, stop: () => stop.abort() };
  };
  /** A person at home allows the move, once this computer's link there is up. */
  const allowed = () =>
    settle(async () =>
      expect(await ask(home.me, "call", "machine.move.allow", { machineId })).toEqual({
        value: null,
      }),
    );
  return { mac, home, macHome, homeHome, wren, otto, work, machineId, atWork, startLink, allowed };
}

type At = Awaited<ReturnType<typeof thisComputerAndHome>>;

/** What the home's record holds on disk, its write-ahead log included. */
const kept = (engineHome: string): string[] =>
  readdirSync(engineHome)
    .filter((name) => name.startsWith("record.sqlite"))
    .map((name) => readFileSync(join(engineHome, name)).toString("utf8"));

/** Wren as this computer's engine still has it: ready, its routine on and its folder here. */
async function stillHere(at: At) {
  expect((await shellNow(at.mac.me)).bots).toContainEqual(
    expect.objectContaining({ id: at.wren, status: "ready" }),
  );
  expect(await routinesOf(at.mac.me, at.wren)).toEqual([{ name: "Morning", enabled: true }]);
  expect(readFileSync(join(at.macHome, "bots", at.wren, "notes.txt"), "utf8")).toBe("Draft.");
}

const wrenAtHome = async (at: At) =>
  (await shellNow(at.home.me)).bots.filter((bot) => bot.name === "Wren");

describe("moving this computer's bots to the engine it joined", () => {
  it("F-713 #2535: a move takes a bot's tasks, chats, memory and routine home, and it keeps working here", async () => {
    const at = await thisComputerAndHome({ joined: true });
    const link = at.startLink();
    await at.allowed();

    const moved = await link.running.move([at.wren]);
    expect(moved).toEqual([{ from: at.wren, botId: expect.any(String), left: [] }]);
    const { botId } = moved[0]!;

    // The home has Wren on the subscription it ran on here, with its chats, memory and routine.
    const shell = await shellNow(at.home.me);
    expect(await wrenAtHome(at)).toEqual([
      expect.objectContaining({ id: botId, status: "ready", subscription: "codex" }),
    ]);
    const tasks = shell.tasks.filter((task) => task.botId === botId);
    expect(tasks).toHaveLength(2);
    const mainThere = tasks.find((task) => task.isMain)!;
    const planThere = tasks.find((task) => task.title === "Launch")!;
    expect(await messagesOf(at.home.me, mainThere.id)).toEqual([
      { role: "person", text: "Remember the plan." },
      { role: "bot", text: "Noted." },
    ]);
    expect(
      (await ask(at.home.me, "read", "bot.file", { botId, name: "MEMORY.md" })).value,
    ).toMatchObject({ text: "The launch is on Friday." });
    expect(await routinesOf(at.home.me, botId)).toEqual([{ name: "Morning", enabled: true }]);

    // This computer's engine has dropped it, its routine with it, so nothing runs twice; its
    // folder is where this computer runs the home's bots.
    const here = (await shellNow(at.mac.me)).bots;
    expect(here.find((bot) => bot.id === at.wren)?.status ?? "removed").toBe("removed");
    expect(await routinesOf(at.mac.me, at.wren)).toEqual([{ name: "Morning", enabled: false }]);
    expect(existsSync(join(at.macHome, "bots", at.wren))).toBe(false);
    const folder = join(at.work, "bots", at.home.running.engineId, botId);
    expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("Draft.");

    // Otto stays here, and nothing of his reached the home.
    expect(here).toContainEqual(expect.objectContaining({ id: at.otto, status: "ready" }));
    for (const bytes of kept(at.homeHome)) expect(bytes).not.toContain("Otto");
    const homeBots = readdirSync(join(at.homeHome, "bots")).filter((name) => !name.startsWith("."));
    expect(homeBots).toEqual([botId]);

    // It works on this computer, in the same folder.
    expect(
      await command(at.home.me, "message.send", { taskId: planThere.id, text: "Go." }),
    ).toMatchObject({ ok: true });
    await settle(async () =>
      expect(await messagesOf(at.home.me, planThere.id)).toContainEqual({
        role: "bot",
        text: "On this Mac.",
      }),
    );
    expect(at.atWork.length).toBeGreaterThan(0);
    for (const input of at.atWork) expect(input.cwd).toBe(folder);
  });

  it("F-713 #2535: a move stopped part way leaves both engines whole, and moving again finishes it once", async () => {
    const at = await thisComputerAndHome({ joined: true });
    const own = at.mac.running.own!;
    let cut: "chat" | "drop" | undefined = "chat";
    let stop = (): void => {};
    const cutting: OwnBots = {
      read(botId) {
        const leaving = own.read(botId);
        if (typeof leaving === "string") return leaving;
        const pages = (taskId: string) => {
          if (cut === "chat") stop();
          return leaving.pages(taskId);
        };
        return { ...leaving, pages };
      },
      async drop(botId, to) {
        const refused = await own.drop(botId, to);
        if (cut === "drop") stop();
        return refused;
      },
    };
    const linkAgain = async () => {
      const link = at.startLink(cutting);
      stop = link.stop;
      await at.allowed();
      return link.running;
    };
    let running = await linkAgain();

    // The link ends while its chats go: this computer still has all of Wren, and the home holds
    // what came with no subscription chosen, so it starts nothing there.
    await expect(running.move([at.wren])).rejects.toThrow(MOVE_LOST);
    await running.done;
    await stillHere(at);
    const [landing] = await wrenAtHome(at);
    const landingTask = (await shellNow(at.home.me)).tasks.find(
      (task) => task.botId === landing!.id,
    )!;
    expect(
      await command(at.home.me, "message.send", { taskId: landingTask.id, text: "Hi" }),
    ).toMatchObject({ ok: false, reason: noSubscriptionLine("Wren") });
    expect(await routinesOf(at.home.me, landing!.id)).toEqual([]);

    // Again, and it ends just after this computer dropped Wren: its routine is off here and not
    // yet made there, so it runs nowhere twice.
    cut = "drop";
    running = await linkAgain();
    await expect(running.move([at.wren])).rejects.toThrow(MOVE_LOST);
    await running.done;
    expect(await routinesOf(at.mac.me, at.wren)).toEqual([{ name: "Morning", enabled: false }]);
    expect(await wrenAtHome(at)).toEqual([expect.objectContaining({ id: landing!.id })]);
    expect(await routinesOf(at.home.me, landing!.id)).toEqual([]);

    // Once more, whole: everything landed once.
    cut = undefined;
    running = await linkAgain();
    expect(await running.move([at.wren])).toEqual([
      { from: at.wren, botId: landing!.id, left: [] },
    ]);
    const tasks = (await shellNow(at.home.me)).tasks.filter((task) => task.botId === landing!.id);
    expect(tasks).toHaveLength(2);
    expect(await messagesOf(at.home.me, tasks.find((task) => task.isMain)!.id)).toEqual([
      { role: "person", text: "Remember the plan." },
      { role: "bot", text: "Noted." },
    ]);
    expect(await routinesOf(at.home.me, landing!.id)).toEqual([{ name: "Morning", enabled: true }]);
    const folder = join(at.work, "bots", at.home.running.engineId, landing!.id);
    expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("Draft.");
  });

  it("F-713 #2535: a move is refused before this computer has joined an engine, and nothing moves", async () => {
    const at = await thisComputerAndHome({ joined: false });
    const link = at.startLink();
    await expect(link.running.move([at.wren])).rejects.toThrow(MOVE_NOT_JOINED);
    await stillHere(at);
    expect(await wrenAtHome(at)).toEqual([]);
  });

  it("F-713 #2535: the home takes nothing of a move until a person there allows it", async () => {
    const at = await thisComputerAndHome({ joined: true });
    const link = at.startLink();
    // Once its link is up.
    await settle(() => expect(link.running.move([at.wren])).rejects.toThrow(MOVE_NOT_ALLOWED));
    await stillHere(at);
    expect(await wrenAtHome(at)).toEqual([]);
  });
});
