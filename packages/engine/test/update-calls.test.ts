// `engine.update.check` and `engine.update` with a stand-in for the program they start, and that
// start itself with a stand-in entry file: no real `update` runs and nothing is fetched.
import { spawn as nodeSpawn } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerControl } from "../src/control.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import type { ServerOwner } from "../src/server.ts";
import {
  outcomeOf,
  TURNS_RUNNING,
  UPDATE_BEGUN,
  updateCallers,
  updateStarter,
  type StartUpdate,
} from "../src/update-calls.ts";
import { callScope } from "../src/wire/scopes.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";
import type * as UpdateCalls from "../src/update-calls.ts";

// The calls as they are with the switch on; `update-switch.test.ts` has the engine with it off.
vi.mock("../src/update-calls.ts", async (actual) => ({
  ...(await actual<typeof UpdateCalls>()),
  IN_APP_UPDATE: true,
}));

const signal = new AbortController().signal;

/** A stand-in for the program: each start waits until the test answers it with what it printed. */
function standIn() {
  const starts: { args: readonly string[]; home: string; answer(printed?: string): void }[] = [];
  const start: StartUpdate = (args, home) =>
    new Promise((resolve) => starts.push({ args, home, answer: resolve }));
  return { start, starts };
}

const callers = (start: StartUpdate | undefined, running = false) =>
  updateCallers({
    record: { turnsRunning: () => running },
    home: "/engine/home",
    ...(start && { start }),
  }).callers;

describe("engine.update", () => {
  it("refuses while a turn runs and starts nothing, unless asked to update now", async () => {
    const { start, starts } = standIn();
    const calls = callers(start, true);
    expect(await calls["engine.update"]!({}, signal)).toEqual({ value: TURNS_RUNNING });
    expect(starts).toEqual([]);
    const now = calls["engine.update"]!({ now: true }, signal);
    await expect.poll(() => starts.length).toBe(1);
    // The home goes with it: a service that runs another home is not restarted.
    expect(starts[0]!.args).toEqual(["--home", "/engine/home", "--now", "--json"]);
    expect(starts[0]!.home).toBe("/engine/home");
    starts[0]!.answer('{"updated":false,"current":"1.0.0"}\n');
    expect(await now).toEqual({ value: { result: "current", current: "1.0.0" } });
  });

  it("#2888: lets the program wait for turns that start meanwhile, unless asked to update now", async () => {
    const { start, starts } = standIn();
    const calls = callers(start);
    const waits = calls["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(1);
    expect(starts[0]!.args).toEqual(["--home", "/engine/home", "--json"]);
    starts[0]!.answer('{"refused":"no-feed"}\n');
    await waits;
    void calls["engine.update"]!({ now: true }, signal);
    await expect.poll(() => starts.length).toBe(2);
    expect(starts[1]!.args).toEqual(["--home", "/engine/home", "--now", "--json"]);
  });

  it("#4704: says while its update waits for turns, and ends the wait when an app asks to update now", async () => {
    const { start, starts } = standIn();
    let running = true;
    const updates = updateCallers({
      record: { turnsRunning: () => running },
      home: "/engine/home",
      start,
    });
    const told: boolean[] = [];
    updates.subscribe(() => told.push(updates.waits()));
    // An update run from a terminal waits as the engine's turns say, and no app is told.
    expect(updates.turnsWait()).toBe(true);
    expect(updates.waits()).toBe(false);
    running = false;
    const first = updates.callers["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(1);
    // A turn started during the download, and the program waits for it.
    running = true;
    expect(updates.turnsWait()).toBe(true);
    expect(updates.waits()).toBe(true);
    // Another device's Update now joins the run and ends the wait at the program's next ask.
    const now = updates.callers["engine.update"]!({ now: true }, signal);
    expect(updates.waits()).toBe(false);
    expect(updates.turnsWait()).toBe(false);
    expect(starts).toHaveLength(1);
    starts[0]!.answer('{"refused":"no-feed"}\n');
    const answer = { value: { result: "failed", reason: "no-feed" } };
    expect(await first).toEqual(answer);
    expect(await now).toEqual(answer);
    expect(told).toEqual([true, false]);
    // The next run waits for turns again.
    running = false;
    void updates.callers["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(2);
    running = true;
    expect(updates.turnsWait()).toBe(true);
    expect(updates.waits()).toBe(true);
  });

  it("runs one at a time: a second call, turns running or not, gets the first one's answer", async () => {
    const { start, starts } = standIn();
    let running = false;
    const calls = updateCallers({
      record: { turnsRunning: () => running },
      home: "/engine/home",
      start,
    }).callers;
    const first = calls["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(1);
    running = true;
    const second = calls["engine.update"]!({}, signal);
    starts[0]!.answer('{"refused":"no-feed"}\n');
    const answer = { value: { result: "failed", reason: "no-feed" } };
    expect(await first).toEqual(answer);
    expect(await second).toEqual(answer);
    expect(starts.length).toBe(1);
    // Once it ended, the next call starts again.
    running = false;
    void calls["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(2);
  });

  it("answers an update waiting for this engine's restart again, starting nothing", async () => {
    const { start, starts } = standIn();
    const calls = callers(start);
    const first = calls["engine.update"]!({}, signal);
    await expect.poll(() => starts.length).toBe(1);
    starts[0]!.answer('{"updated":true,"from":"1.0.0","to":"2.0.0"}\n');
    const installed = { value: { result: "updated", from: "1.0.0", to: "2.0.0" } };
    expect(await first).toEqual(installed);
    expect(await calls["engine.update.check"]!({}, signal)).toEqual(installed);
    expect(await calls["engine.update"]!({}, signal)).toEqual(installed);
    expect(starts).toHaveLength(1);
  });

  it("checks with --check, one at a time, whatever turns run", async () => {
    const { start, starts } = standIn();
    const calls = callers(start, true);
    const first = calls["engine.update.check"]!({}, signal);
    const second = calls["engine.update.check"]!({}, signal);
    await expect.poll(() => starts.length).toBe(1);
    expect(starts[0]!.args).toEqual(["--check", "--json"]);
    starts[0]!.answer('{"available":"2.0.0","current":"1.0.0"}\n');
    const answer = { value: { result: "available", current: "1.0.0", newest: "2.0.0" } };
    expect(await first).toEqual(answer);
    expect(await second).toEqual(answer);
  });

  it("#8715: an engine the desktop app runs says so with not-packaged, and one whose program can't be started says unexpected", async () => {
    const failed = { value: { result: "failed", reason: "not-packaged", inApp: true } };
    expect(await callers(undefined)["engine.update"]!({}, signal)).toEqual(failed);
    expect(await callers(undefined)["engine.update.check"]!({}, signal)).toEqual(failed);
    const throws: StartUpdate = () => Promise.reject(new Error("EACCES /engine/home"));
    expect(await callers(throws)["engine.update"]!({}, signal)).toEqual({
      value: { result: "failed", reason: "unexpected" },
    });
  });

  it("#5164: a disk too full to start the program is told as that", async () => {
    const full = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    const { "engine.update": update } = callers(() => Promise.reject(full));
    expect(await update!({}, signal)).toEqual({ value: { result: "failed", reason: "disk-full" } });
  });

  it("#5164: passes on how many bytes are missing, and nothing that is no such number", () => {
    const failed = { result: "failed", reason: "no-room" };
    expect(outcomeOf('{"refused":"no-room","missing":1600000000}\n')).toEqual({
      ...failed,
      missing: 1_600_000_000,
    });
    for (const missing of ["0", "-5", "1.5", '"2 GB"', "null"])
      expect(outcomeOf(`{"refused":"no-room","missing":${missing}}\n`), missing).toEqual(failed);
  });

  it("#8386: passes on what is needed and what is free, and no pair that isn't too little room", () => {
    const failed = { result: "failed", reason: "no-room", missing: 1_200_000_000 };
    const outcome = (room: unknown) =>
      outcomeOf(`${JSON.stringify({ refused: "no-room", missing: 1_200_000_000, room })}\n`);
    const room = { needed: 3_000_000_000, free: 1_800_000_000 };
    expect(outcome(room)).toEqual({ ...failed, room });
    expect(outcome({ ...room, more: "words" })).toEqual({ ...failed, room });
    for (const other of [
      ...[undefined, null, 3, "3 GB", {}, { needed: 3 }, { needed: 3, free: "1" }],
      ...[
        { needed: 3, free: -1 },
        { needed: 3, free: 3 },
        { needed: 1.5, free: 1 },
      ],
    ])
      expect(outcome(other), JSON.stringify(other)).toEqual(failed);
  });

  it("passes on what the program printed last, and nothing it did not say as an answer", () => {
    expect(outcomeOf('{"updated":true,"from":"1.0.0","to":"2.0.0","teamChecked":true}\n')).toEqual({
      result: "updated",
      from: "1.0.0",
      to: "2.0.0",
    });
    expect(outcomeOf("a warning\n" + '{"available":"2.0.0-beta.1","current":"1.0.0"}')).toEqual({
      result: "available",
      current: "1.0.0",
      newest: "2.0.0-beta.1",
    });
    expect(outcomeOf('{"refused":"rolled-back"}\n')).toEqual({
      result: "failed",
      reason: "rolled-back",
    });
    expect(outcomeOf(undefined)).toEqual({ result: "failed", reason: "not-supported" });
    const failed = { result: "failed", reason: "unexpected" };
    for (const printed of [
      "",
      "Bootstrap failed\n",
      "null",
      '{"updated":true,"from":"1.0.0","to":"/a/path"}',
      '{"refused":"A sentence with /a/path in it"}',
      '{"back":true,"from":"2.0.0","to":"1.0.0"}',
    ]) {
      expect(outcomeOf(printed), printed).toEqual(failed);
    }
  });
});

let ids = 0;
async function ask(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
  }
}

describe("on the wire", () => {
  it("needs manage, which a paired device has as well as the owner", async () => {
    expect(callScope("engine.update")).toBe("manage");
    expect(callScope("engine.update.check")).toBe("manage");
    const home = join(tempDir("update-calls-"), "home");
    const asked: string[] = [];
    const start: StartUpdate = async (args, given) => {
      asked.push(given);
      return args[0] === "--check"
        ? '{"updated":false,"current":"1.0.0"}'
        : '{"refused":"not-packaged"}';
    };
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      update: start,
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    expect(await ask(me, "engine.update.check")).toEqual({
      value: { result: "current", current: "1.0.0" },
    });
    const created = await ask(me, "device.code.create", { host: null });
    const { code } = (created as { value: { code: string } }).value;
    const phone = await connect(engine.port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Pip's phone" } });
    expect(await phone.next()).toMatchObject({ t: "welcome" });
    expect(await ask(phone, "engine.update", { now: true })).toEqual({
      value: { result: "failed", reason: "not-packaged" },
    });
    expect(asked).toEqual([home, home]);
  });

  it("#2888: the control socket says whether a turn is running or queued, for the update to wait on", async () => {
    const record = testRecord();
    const owner = {
      sharing: () => ({ on: false, devices: 0 }),
      tunnel: () => undefined,
      lan: () => undefined,
    } as unknown as ServerOwner;
    const engine = { port: 1, engineId: "e", owner, turnsRunning: () => record.turnsRunning() };
    const clock = { after: () => () => {} };
    const status = () => answerControl(engine, '{"request":"status"}', signal, clock);
    expect(await status()).toMatchObject({ ok: true, turnsRunning: false });
    sendMessage(record, taskIdOf(createTask(record)), "send-1");
    expect(await status()).toMatchObject({ ok: true, turnsRunning: true });
  });

  it("#4704: the control socket answers an update's ask as it waits from the update, refusing other marks", async () => {
    const owner = {
      sharing: () => ({ on: false, devices: 0 }),
      tunnel: () => undefined,
      lan: () => undefined,
    } as unknown as ServerOwner;
    // As an engine whose update an app asked to go now: its turns run, but the update waits no more.
    const engine = { port: 1, engineId: "e", owner, turnsRunning: (waiting: boolean) => !waiting };
    const clock = { after: () => () => {} };
    const status = (line: string) => answerControl(engine, line, signal, clock);
    expect(await status('{"request":"status"}')).toMatchObject({ ok: true, turnsRunning: true });
    expect(await status('{"request":"status","waiting":true}')).toMatchObject({
      ok: true,
      turnsRunning: false,
    });
    expect(await status('{"request":"status","waiting":false}')).toEqual({
      ok: false,
      reason: "unknown request",
    });
  });

  it("#4704: the shell says while the engine's update waits for turns, until an app asks to update now", async () => {
    const record = testRecord();
    const { start, starts } = standIn();
    const updates = updateCallers({ record, home: "/engine/home", start });
    const server = await serve(record, { callers: updates.callers, updates });
    const me = await owner(server.port);
    const until = async (found: (frame: Frame) => boolean) => {
      for (;;) {
        const frame = await me.next();
        if (found(frame)) return frame;
      }
    };
    me.send({ t: "follow", stream: "shell" });
    expect(await until((frame) => frame.t === "shell")).not.toHaveProperty("updateWaits");
    me.send({ t: "call", id: "update", kind: "engine.update", payload: {} });
    await expect.poll(() => starts.length).toBe(1);
    sendMessage(record, taskIdOf(createTask(record)), "send-1");
    expect(updates.turnsWait()).toBe(true);
    await until((frame) => frame.t === "shell" && frame.updateWaits === true);
    me.send({ t: "call", id: "now", kind: "engine.update", payload: { now: true } });
    await until((frame) => frame.t === "shell" && !("updateWaits" in frame));
    expect(updates.turnsWait()).toBe(false);
    starts[0]!.answer('{"refused":"no-feed"}\n');
    const failed = { ok: true, value: { result: "failed", reason: "no-feed" } };
    expect(await until((frame) => frame.id === "update")).toMatchObject(failed);
    expect(await until((frame) => frame.id === "now")).toMatchObject(failed);
  });

  /** A record with one turn begun, and on it each of `asks` open, a question or an approval. */
  const asking = (...asks: Frame[]) => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send-1");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 3000 });
    asks.forEach((ask, at) =>
      record.commit({
        id: `ask-${at}`,
        kind: "turn.request",
        payload: {
          turnId,
          requestId: `request-${at}`,
          status: "open",
          prompt: "Go on?",
          options: [{ id: "yes", label: "Yes" }],
          ...ask,
        },
        at: 4000 + at,
      }),
    );
    return record;
  };
  const MAIL = {
    kind: "access",
    mail: {
      from: "pip@example.invalid",
      to: ["ada@example.invalid"],
      cc: [],
      bcc: [],
      subject: "Tides",
      body: "Low at 6:12.",
      digest: "0".repeat(64),
      state: "waiting",
    },
  };

  it("#7081: an engine update waits for a hidden answer even with another question open", async () => {
    const plain = { kind: "question" };
    const hidden = { ...plain, secret: true };
    for (const record of [asking(hidden), asking(plain, hidden)]) {
      const { start, starts } = standIn();
      const updates = updateCallers({ record, home: "/engine/home", start });
      expect(updates.turnsWait()).toBe(true);
      expect(await updates.callers["engine.update"]!({}, signal)).toEqual({ value: TURNS_RUNNING });
      expect(starts).toEqual([]);
    }
  });

  it("#2888: does not count a turn that only asks a question, which a restart keeps open", () => {
    expect(asking().turnsRunning()).toBe(true);
    expect(asking({ kind: "question" }).turnsRunning()).toBe(false);
  });

  it("#2888: counts a turn with an approval or an email card open, which a restart closes", () => {
    expect(asking({ kind: "approval" }).turnsRunning()).toBe(true);
    expect(asking({ kind: "approval", action: MAIL }).turnsRunning()).toBe(true);
    expect(asking({ kind: "question" }, { kind: "approval" }).turnsRunning()).toBe(true);
  });

  it("#2888: does not count a message queued for a linked computer, which goes there after a restart", () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'machine-1' WHERE id = 'bot-1'");
    db.close();
    sendMessage(record, taskIdOf(createTask(record)), "send-1");
    expect(record.turnsRunning()).toBe(false);
  });

  it("counts a queued or running turn of the record as one a restart would stop", () => {
    const record = testRecord();
    expect(record.turnsRunning()).toBe(false);
    const created = createTask(record);
    sendMessage(record, taskIdOf(created), "send-1");
    expect(record.turnsRunning()).toBe(true);
  });
});

describe("the program's start", () => {
  /** An entry file that prints a line, then its answer, as `update --json` would. */
  const entryPrinting = (answer: string) => {
    const entry = join(tempDir("update-entry-"), "engine.mjs");
    writeFileSync(
      entry,
      `process.stdout.write("a line before\\n" + JSON.stringify(process.argv.slice(2)) + ${JSON.stringify(answer)});`,
    );
    return entry;
  };

  it("runs it in a session of its own, its output to a file it leaves nothing of", async () => {
    const home = tempDir("update-home-");
    const seen: Parameters<typeof nodeSpawn>[2][] = [];
    const spawn = ((command: string, args: readonly string[], options: object) => {
      seen.push(options);
      return nodeSpawn(command, args, options);
    }) as typeof nodeSpawn;
    const start = updateStarter(process.execPath, entryPrinting("\n{}"), "darwin", spawn);
    const printed = await start(["--check", "--json"], home);
    expect(printed).toBe('a line before\n["update","--check","--json"]\n{}');
    expect(seen).toEqual([
      expect.objectContaining({
        detached: true,
        shell: false,
        stdio: ["ignore", expect.any(Number), "ignore"],
      }),
    ]);
    expect(readdirSync(home)).toEqual([]);
  });

  it("#5144: a program ended or crashed after it began is cut off, and one that never began is not", async () => {
    for (const [does, reason] of [
      [`process.kill(process.pid, "SIGKILL")`, "cut-off"],
      [`throw new Error("crashed")`, "cut-off"],
      [`process.stdout.write('{"refused":"failed"}\\n')`, "failed"],
      [undefined, "unexpected"],
    ] as const) {
      const entry = join(tempDir("update-entry-"), "engine.mjs");
      const begins = `process.stdout.write(${JSON.stringify(UPDATE_BEGUN)}); ${does};`;
      writeFileSync(entry, does === undefined ? `throw new Error("no start");` : begins);
      const { callers } = updateCallers({
        record: { turnsRunning: () => false },
        home: tempDir("update-home-"),
        start: updateStarter(process.execPath, entry, "darwin"),
      });
      expect(await callers["engine.update"]!({}, signal), does).toEqual({
        value: { result: "failed", reason },
      });
    }
  });

  it("runs it as a scope of its own on Linux, and starts nothing where it can't", async () => {
    const home = tempDir("update-home-");
    const commands: string[][] = [];
    // `systemd-run` as a program that is not there: nothing starts, and that is what is said.
    const spawn = ((command: string, args: readonly string[], options: object) => {
      commands.push([command, ...args]);
      return nodeSpawn(join(home, "not-there"), args, options);
    }) as typeof nodeSpawn;
    expect(
      await updateStarter("/lib/node", "/lib/engine.mjs", "linux", spawn)(["--json"], home),
    ).toBe(undefined);
    expect(commands).toEqual([
      [
        "systemd-run",
        "--user",
        "--scope",
        "--collect",
        "--quiet",
        "--",
        "/lib/node",
        "/lib/engine.mjs",
        "update",
        "--json",
      ],
    ]);
    expect(
      await updateStarter("/lib/node", "/lib/engine.mjs", "win32", spawn)(["--json"], home),
    ).toBe(undefined);
    expect(commands.length).toBe(1);
    expect(readdirSync(home)).toEqual([]);
  });
});
