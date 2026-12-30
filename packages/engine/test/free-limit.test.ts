// A bot whose turn stops because OpenCode's free models are used up, from the program to the
// record: what the turn says, what its row says, a routine's run, and an engine that ends while one
// waits. The program is a made-up one; no model is behind it.
import { spawn } from "node:child_process";
import { chmodSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpAdapter,
  OPENCODE,
  type AgentAdapter,
  type AgentLook,
  type ProgramLaunch,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LIMIT_ASK_MS } from "../../agents/src/acp/session.ts";
import { spawnCodex } from "../../agents/src/codex/transport.ts";
import { carriedOnLine, startEngine } from "../src/index.ts";
import type { ShellSubscription, Turn } from "../src/wire/frames.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

const FAKE = fileURLToPath(new URL("../../agents/test/acp/fake-opencode.mjs", import.meta.url));
const FREE = [
  {
    ...{ id: "opencode/pickle-free", name: "Pickle", isDefault: true },
    ...{ efforts: [], fast: false, free: true },
  },
];
const HOUR = 3_600_000;

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until<T>(peer: Peer, read: (frame: Frame) => T | undefined): Promise<T> {
  for (;;) {
    const found = read(await peer.next());
    if (found !== undefined) return found;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame) {
  const id = `free-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = t === "command" ? "result" : "answer";
  return until(peer, (frame) => (frame.t === answer && frame.id === id ? frame : undefined));
}

/** An engine on `home` whose OpenCode is the made-up one, asked of its limit only when `asks`. */
async function engineOn(
  home: string,
  {
    look = { found: true, onlyFree: true, models: FREE },
    asks = true,
    env = {},
    startEnv = () => ({}),
  } = {} as {
    look?: AgentLook;
    asks?: boolean;
    env?: Record<string, string>;
    /** More for the `nth` start of the program. */
    startEnv?: (nth: number) => Record<string, string>;
  },
) {
  chmodSync(FAKE, 0o755);
  const looks = { now: look };
  const launches: ProgramLaunch[] = [];
  const pids: number[] = [];
  const ends: Promise<unknown>[] = [];
  // Each start's own file goes once its program has ended. Runs last, after the engine closes.
  onTestFinished(async () => void (await Promise.all(ends)));
  const acp = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    programPath: FAKE,
    clock: {
      sleep: (ms) =>
        ms === LIMIT_ASK_MS && asks
          ? new Promise((resolve) => setTimeout(resolve, 40).unref())
          : new Promise(() => {}),
    },
    start: (launch) => {
      launches.push(launch);
      const given = { ...launch, env: { ...launch.env, ...startEnv(launches.length) } };
      return spawnCodex(given, ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        pids.push(child.pid!);
        ends.push(new Promise((resolve) => child.once("close", resolve)));
        return child;
      }) as typeof spawn);
    },
  });
  const adapter: AgentAdapter = {
    kind: "opencode",
    capabilities: () => acp.capabilities(),
    look: async () => looks.now,
    openSession: (input) => acp.openSession(input),
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["opencode", adapter]]),
    env: { PATH: process.env.PATH ?? "", ...env },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  return { engine, peer, launches, pids, looks };
}

/** Otto on OpenCode's free model, and a chat with him. */
async function otto(peer: Peer) {
  await until(peer, (frame) =>
    (frame.agents as Frame[] | undefined)?.some(
      (row) => row.agent === "opencode" && row.state !== "looking",
    )
      ? true
      : undefined,
  );
  await send(peer, "command", "settings.set", { freeModels: true });
  const made = await send(peer, "command", "bot.create", {
    ...{ name: "Otto", job: "Helps.", agent: "opencode", model: FREE[0]!.id },
  });
  expect(made).toMatchObject({ ok: true });
  const botId = (made.made as string[])[0]!;
  await until(peer, (frame) =>
    (frame.bots as Frame[] | undefined)?.some((bot) => bot.id === botId && bot.status === "ready")
      ? true
      : undefined,
  );
  const task = await send(peer, "command", "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0]!;
  peer.send({ t: "follow", stream: "task", taskId });
  return { botId, taskId };
}

const eventOf = (frame: Frame, kind: string) =>
  frame.t === "task.events"
    ? (frame.events as { kind: string; payload: Partial<Turn> }[]).find(
        (event) => event.kind === kind,
      )?.payload
    : undefined;
const ended = (peer: Peer) => until(peer, (frame) => eventOf(frame, "turn.ended"));

/** OpenCode's subscription, as the next shell after a fresh one is asked for says it. */
async function subscriptionOf(port: number) {
  const peer = await owner(port);
  peer.send({ t: "follow", stream: "shell" });
  return until(peer, (frame) =>
    (frame.subscriptions as ShellSubscription[] | undefined)?.find(
      (each) => each.agent === "opencode",
    ),
  );
}

/** Whether any file under `folder` holds `text`. */
const holds = (folder: string, text: string): boolean =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .some((entry) => readFileSync(join(entry.parentPath, entry.name)).includes(text));

const USED_UP = {
  ...{ status: "failed", failureKind: "usage-limit", failureChoice: "free-models" },
  failureMessage: "OpenCode's free models are used up for now.",
};

describe("a bot on OpenCode's free models, once they are used up", () => {
  it("#5467: its turn ends with the time they go on, OpenCode is used up until then, and its program is gone", async () => {
    const home = join(tempDir("engine-free-"), "home");
    const { engine, peer, launches, pids } = await engineOn(home);
    const { taskId } = await otto(peer);
    const before = Date.now();
    await send(peer, "command", "message.send", { taskId, text: "used up until later" });
    const end = await ended(peer);
    expect(end).toMatchObject(USED_UP);
    expect(end.resetsAt! - before).toBeGreaterThanOrEqual(5 * HOUR);
    await vi.waitFor(async () =>
      expect((await subscriptionOf(engine.port)).out).toMatchObject({ until: end.resetsAt }),
    );
    await vi.waitFor(() => expect(running(pids.at(-1)!)).toBe(false), 5_000);
    // They go on: the chat does too, on a program of its own, and nothing is used up any more.
    await send(peer, "command", "message.send", { taskId, text: "Hello" });
    expect(await ended(peer)).toMatchObject({ status: "finished" });
    expect(pids).toHaveLength(2);
    await vi.waitFor(async () => expect((await subscriptionOf(engine.port)).out).toBeNull());
    // What each start was given is kept nowhere.
    await engine.close();
    const given = launches.map(({ env }) => env!.OPENCODE_SERVER_PASSWORD!);
    expect(given.length).toBeGreaterThan(0);
    for (const each of given) expect(holds(home, each)).toBe(false);
  });

  it("#5467: with another provider too, only the turn says it: OpenCode isn't used up", async () => {
    const look = { found: true, signedIn: true, models: FREE } as const;
    const { engine, peer } = await engineOn(join(tempDir("engine-free-"), "home"), { look });
    const { taskId } = await otto(peer);
    await send(peer, "command", "message.send", { taskId, text: "used up until later" });
    expect(await ended(peer)).toMatchObject(USED_UP);
    expect((await subscriptionOf(engine.port)).out).toBeNull();
  });

  it("#5467: once OpenCode has another provider, it is no longer used up", async () => {
    const { engine, peer, looks } = await engineOn(join(tempDir("engine-free-"), "home"));
    const { taskId } = await otto(peer);
    await send(peer, "command", "message.send", { taskId, text: "used up until later" });
    await ended(peer);
    await vi.waitFor(async () => expect((await subscriptionOf(engine.port)).out).not.toBeNull());
    looks.now = { found: true, signedIn: true, models: FREE };
    await send(peer, "call", "agents.look", { fresh: true });
    await vi.waitFor(async () => expect((await subscriptionOf(engine.port)).out).toBeNull());
  });

  const marked = async (port: number) =>
    vi.waitFor(async () => expect((await subscriptionOf(port)).out).not.toBeNull());
  const unmarked = async (port: number) =>
    vi.waitFor(async () => expect((await subscriptionOf(port)).out).toBeNull());

  it("#5634: once OpenCode has another provider it is no longer used up, also after the engine started again", async () => {
    const home = join(tempDir("engine-free-"), "home");
    const first = await engineOn(home);
    const { taskId } = await otto(first.peer);
    await send(first.peer, "command", "message.send", { taskId, text: "used up until later" });
    await ended(first.peer);
    await marked(first.engine.port);
    await first.engine.close();
    const { engine } = await engineOn(home, {
      look: { found: true, signedIn: true, models: FREE },
    });
    await unmarked(engine.port);
  });

  it.each([
    ["a sign-in", { found: true, signedIn: true, models: FREE }],
    [
      "another provider's model",
      { found: true, models: [...FREE, { ...FREE[0]!, id: "bravo/small", free: false }] },
    ],
  ] as [string, AgentLook][])(
    "#5634: a check that couldn't tell leaves the used-up mark, and one that then finds %s takes it",
    async (_, found) => {
      const { engine, peer, looks } = await engineOn(join(tempDir("engine-free-"), "home"));
      const { taskId } = await otto(peer);
      await send(peer, "command", "message.send", { taskId, text: "used up until later" });
      await ended(peer);
      await marked(engine.port);
      looks.now = { found: true, models: FREE };
      await send(peer, "call", "agents.look", { fresh: true });
      expect((await subscriptionOf(engine.port)).out).not.toBeNull();
      looks.now = found;
      await send(peer, "call", "agents.look", { fresh: true });
      await unmarked(engine.port);
    },
  );

  it("#5467: a routine's run ends the same way, and isn't left waiting", async () => {
    const { peer, pids } = await engineOn(join(tempDir("engine-free-"), "home"));
    const { botId } = await otto(peer);
    const made = await send(peer, "command", "checkin.create", {
      ...{ botId, name: "Morning", text: "used up until later", target: "one-task" },
      schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
    });
    expect(made).toMatchObject({ ok: true });
    const checkInId = (made.made as string[])[0]!;
    const ran = await send(peer, "command", "checkin.run", { checkInId });
    const runs = await until(peer, (frame) =>
      (frame.tasks as Frame[] | undefined)?.find(({ id }) =>
        (ran.made as string[]).includes(id as string),
      ),
    );
    peer.send({ t: "follow", stream: "task", taskId: runs.id });
    // It may have ended before it was followed.
    const end = await until(peer, (frame) =>
      frame.t === "task.snapshot" && frame.taskId === runs.id
        ? (frame.turns as Turn[]).find((turn) => turn.endedAt !== null)
        : eventOf(frame, "turn.ended"),
    );
    expect(end).toMatchObject(USED_UP);
    await vi.waitFor(() => expect(running(pids.at(-1)!)).toBe(false), 5_000);
  });

  it("#5467: one that waits as the engine is updated: its program ends with the old engine, and its next message says the limit", async () => {
    const home = join(tempDir("engine-free-"), "home");
    // The engine before: it never asks, so the turn waits.
    const old = await engineOn(home, { asks: false });
    const { taskId } = await otto(old.peer);
    await send(old.peer, "command", "message.send", { taskId, text: "used up until later" });
    await until(old.peer, (frame) => eventOf(frame, "turn.handed"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(old.pids).toHaveLength(1);
    expect(running(old.pids[0]!)).toBe(true);
    await old.engine.close();
    await vi.waitFor(() => expect(running(old.pids[0]!)).toBe(false), 5_000);

    const { peer } = await engineOn(home);
    peer.send({ t: "follow", stream: "task", taskId });
    const turns = await until(peer, (frame) =>
      frame.t === "task.snapshot" ? (frame.turns as Turn[]) : undefined,
    );
    expect(turns.map(({ status }) => status)).toEqual(["stopped"]);
    await send(peer, "command", "message.send", { taskId, text: "used up until later" });
    expect(await ended(peer)).toMatchObject(USED_UP);
  });
});

it("#5080: a bot that asks first says when OpenCode didn't take its rules, and the same message goes on a new program", async () => {
  const { peer, pids } = await engineOn(join(tempDir("engine-free-"), "home"), {
    startEnv: (nth) => (nth === 1 ? { FAKE_RULE_AFTER: "bash" } : {}),
  });
  const { botId, taskId } = await otto(peer);
  await send(peer, "command", "bot.update", { botId, permissions: "ask" });
  await send(peer, "command", "message.send", { taskId, text: "Hello" });
  const end = await ended(peer);
  expect(end).toMatchObject({
    ...{ status: "failed", failureKind: "other" },
    failureMessage:
      "OpenCode didn't take the rules for Ask before changes, so nothing was sent. Try again, or let Otto run on something else.",
  });
  expect(end).not.toHaveProperty("failureDetail");
  await vi.waitFor(() => expect(running(pids[0]!)).toBe(false), 5_000);
  await send(peer, "command", "message.send", { taskId, text: "Hello" });
  expect(await ended(peer)).toMatchObject({ status: "finished" });
  expect(pids).toHaveLength(2);
});

it("#5810: while OpenCode loads the person's tools the run is running, and Stop ends it with nothing sent", async () => {
  const folder = tempDir("engine-loading-");
  const log = join(folder, "log");
  const { peer, pids } = await engineOn(join(folder, "home"), {
    startEnv: () => ({ FAKE_LOADING: log }),
  });
  const { botId, taskId } = await otto(peer);
  await send(peer, "command", "bot.update", { botId, permissions: "ask" });
  await send(peer, "command", "message.send", { taskId, text: "Hello" });
  await vi.waitFor(() => expect(readFileSync(log, "utf8")).toBe("asked\n"), 5_000);
  peer.send({ t: "unfollow", stream: "task", taskId });
  peer.send({ t: "follow", stream: "task", taskId });
  const [turn] = await until(peer, (frame) =>
    frame.t === "task.snapshot" ? (frame.turns as Turn[]) : undefined,
  );
  expect(turn).toMatchObject({ status: "running" });
  // The task's row says so while it lasts.
  const row = (loads: true | undefined) =>
    until(peer, (frame) => {
      if (frame.t !== "shell") return undefined;
      const task = (frame.tasks as { id: string; loadsTools?: true }[]).find(
        ({ id }) => id === taskId,
      );
      return task !== undefined && task.loadsTools === loads ? task : undefined;
    });
  peer.send({ t: "follow", stream: "shell" });
  await row(true);
  await send(peer, "command", "turn.stop", { turnId: turn!.id });
  expect(await ended(peer)).toMatchObject({ status: "stopped" });
  peer.send({ t: "follow", stream: "shell" });
  expect(await row(undefined)).not.toHaveProperty("loadsTools");
  expect(readFileSync(log, "utf8")).toBe("asked\n");
  // It goes on loading.
  expect(running(pids[0]!)).toBe(true);
});

it("#6641: a bot's chat says once what it does by itself on OpenCode while it asks first, and again once that was off", async () => {
  const { peer } = await engineOn(join(tempDir("engine-free-"), "home"));
  const { botId, taskId } = await otto(peer);
  /** What the chat says of it, as it is opened anew. */
  const said = async () => {
    peer.send({ t: "unfollow", stream: "task", taskId });
    peer.send({ t: "follow", stream: "task", taskId });
    const { messages } = await until(peer, (frame) =>
      frame.t === "task.snapshot"
        ? (frame as unknown as { messages: { role: string; text: string; line: unknown }[] })
        : undefined,
    );
    return messages.filter(({ text }) => text.includes("by itself"));
  };
  // In words of its own, with no kind of line an older app wouldn't show.
  const line = {
    ...{ role: "system", line: null },
    text:
      "With Ask before changes on, Otto can answer by itself and read most files on the computer " +
      "it runs on, and asks before it changes files or runs a command.",
  };
  for (const [permissions, lines] of [
    ["full", []],
    ["ask", [line]],
    ["ask", [line]],
    ["full", [line]],
    ["ask", [line, line]],
  ] as const) {
    await send(peer, "command", "bot.update", { botId, permissions });
    await send(peer, "command", "message.send", { taskId, text: "Hello" });
    expect(await ended(peer)).toMatchObject({ status: "finished" });
    expect(await said()).toMatchObject(lines);
  }
});

describe("a chat whose conversation OpenCode doesn't have", () => {
  /** What the chat says of its conversation, a new one's beginning included, and the bot's last words. */
  const chatOf = async (peer: Peer, taskId: string) => {
    peer.send({ t: "unfollow", stream: "task", taskId });
    peer.send({ t: "follow", stream: "task", taskId });
    const { messages } = await until(peer, (frame) =>
      frame.t === "task.snapshot"
        ? (frame as unknown as { messages: { role: string; text: string }[] })
        : undefined,
    );
    const by = (role: string) =>
      messages.filter((each) => each.role === role).map((each) => each.text);
    const lines = by("system").filter((line) => line.includes("conversation"));
    return { lines, said: by("bot").at(-1)! };
  };
  const sends = async (peer: Peer, taskId: string, text: string) => {
    await send(peer, "command", "message.send", { taskId, text });
    return ended(peer);
  };
  const FINISHED = { status: "finished" };
  /** Each start of OpenCode has a conversation of its own, and no other. */
  const itsOwn = (nth: number) => ({ FAKE_SESSION: `ses_${nth}` });

  it("#5829: goes on in a new one with what was said, and stays there", async () => {
    const home = join(tempDir("engine-gone-"), "home");
    const first = await engineOn(home);
    const { taskId } = await otto(first.peer);
    expect(await sends(first.peer, taskId, "The launch is on Friday")).toMatchObject(FINISHED);
    await first.engine.close();
    /** The chat after `text`, on an engine whose OpenCode has only `ses_next`. */
    const after = async (text: string) => {
      const startEnv = () => ({ FAKE_SESSION: "ses_next" });
      const { engine, peer, pids } = await engineOn(home, { startEnv });
      await chatOf(peer, taskId);
      expect(await sends(peer, taskId, text)).toMatchObject(FINISHED);
      expect(pids).toHaveLength(1);
      const chat = await chatOf(peer, taskId);
      await engine.close();
      return chat;
    };
    const went = await after("Please say what you were given");
    expect(went.lines).toEqual([carriedOnLine("opencode")]);
    expect(went.said).toContain("The launch is on Friday");
    // It is taken up from here on, and given nothing a second time.
    const next = await after("And say what you were given");
    expect(next.lines).toEqual([carriedOnLine("opencode")]);
    expect(next.said).toContain("And say what you were given");
    expect(next.said).not.toContain("The launch is on Friday");
  });

  it.each([
    ["with full access", "full", {}],
    ["that asks first", "ask", {}],
    ["on an OpenCode that says nothing of it", "full", { FAKE_SILENT: "1" }],
  ])(
    "#5829: deleted while its OpenCode runs, the next message goes on in a new one: a bot %s",
    async (_, permissions, env) => {
      const { peer, pids } = await engineOn(join(tempDir("engine-gone-"), "home"), {
        startEnv: (nth) => ({ ...itsOwn(nth), ...env }),
      });
      const { botId, taskId } = await otto(peer);
      await send(peer, "command", "bot.update", { botId, permissions });
      await sends(peer, taskId, "The launch is on Friday");
      await sends(peer, taskId, "This chat is deleted after this");
      expect(pids).toHaveLength(1);
      expect(await sends(peer, taskId, "Please say what you were given")).toMatchObject(FINISHED);
      expect(pids).toHaveLength(2);
      const { lines, said } = await chatOf(peer, taskId);
      expect(lines).toEqual([carriedOnLine("opencode")]);
      expect(said).toContain("The launch is on Friday");
      await vi.waitFor(() => expect(running(pids[0]!)).toBe(false), 5_000);
      // And the one after goes on there.
      expect(await sends(peer, taskId, "Hello")).toMatchObject(FINISHED);
      expect(pids).toHaveLength(2);
      expect((await chatOf(peer, taskId)).lines).toHaveLength(1);
    },
  );

  it("#5829: deleted at work, that run ends and isn't done twice, and the next message goes on in a new one", async () => {
    const { peer, pids } = await engineOn(join(tempDir("engine-gone-"), "home"), {
      startEnv: itsOwn,
    });
    const { taskId } = await otto(peer);
    await sends(peer, taskId, "The launch is on Friday");
    expect(await sends(peer, taskId, "This chat is deleted at work")).toMatchObject({
      status: "failed",
    });
    expect(pids).toHaveLength(1);
    expect((await chatOf(peer, taskId)).lines).toEqual([]);
    expect(await sends(peer, taskId, "Please say what you were given")).toMatchObject(FINISHED);
    const { lines, said } = await chatOf(peer, taskId);
    expect(lines).toEqual([carriedOnLine("opencode")]);
    expect(said).toContain("The launch is on Friday");
  });

  it.each(["a step", "thinking", "words", "a question"])(
    "#6070: a message isn't done twice when its run fails, only then says %s, and its conversation is gone",
    async (late) => {
      const { peer, pids } = await engineOn(join(tempDir("engine-gone-"), "home"), {
        startEnv: itsOwn,
      });
      const { taskId } = await otto(peer);
      await sends(peer, taskId, "The launch is on Friday");
      const end = await sends(peer, taskId, `This chat is deleted and then says ${late}`);
      expect(end).toMatchObject({ status: "failed" });
      // No new conversation was begun for it.
      expect(pids).toHaveLength(1);
      expect((await chatOf(peer, taskId)).lines).toEqual([]);
    },
  );

  it.each([
    ["the new one is gone too", 2, ["The launch is on Friday", "This chat is deleted after this"]],
    ["it is the chat's first message", 1, []],
  ] as const)(
    "#5658: a message that fails as its conversation is gone says to send it again, and goes on so: %s",
    async (_, goneIn, earlier) => {
      const { peer, pids } = await engineOn(join(tempDir("engine-gone-"), "home"), {
        startEnv: (nth) => ({
          ...itsOwn(nth),
          FAKE_SILENT: "1",
          ...(nth === goneIn && { FAKE_DELETED: "1" }),
        }),
      });
      const { botId, taskId } = await otto(peer);
      await send(peer, "command", "bot.update", { botId, permissions: "full" });
      for (const text of earlier) await sends(peer, taskId, text);
      const text = "Please say what you were given";
      expect(await sends(peer, taskId, text)).toMatchObject({
        status: "failed",
        failureMessage:
          "OpenCode doesn't have this conversation any more. Send your message again to go on with what's in this chat.",
      });
      expect(await sends(peer, taskId, text)).toMatchObject(FINISHED);
      expect(pids).toHaveLength(goneIn + 1);
      const { said } = await chatOf(peer, taskId);
      for (const each of [...earlier, `]\n${text}`]) expect(said).toContain(each);
    },
  );

  it("#5829: OpenCode doesn't say that it's gone: the message fails, and no new one begins", async () => {
    const { peer, pids } = await engineOn(join(tempDir("engine-gone-"), "home"), {
      startEnv: (nth) => ({ ...itsOwn(nth), FAKE_LOCKED: "1" }),
    });
    const { botId, taskId } = await otto(peer);
    await send(peer, "command", "bot.update", { botId, permissions: "full" });
    expect(await sends(peer, taskId, "This chat is deleted after this")).toMatchObject(FINISHED);
    expect(await sends(peer, taskId, "Hello")).toMatchObject({ status: "failed" });
    expect(pids).toHaveLength(1);
    expect((await chatOf(peer, taskId)).lines).toEqual([]);
  });
});
