// What is left of the copies made for a message whose files could not all be made ready, so its
// agent was given none of them. The engine is a real one in a home of its own, with the scripted
// agent. A stand-in refuses the engine's own renames and removals, as Windows does for a file
// another program holds open; what Windows itself does is not checked here.
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type * as NodeFs from "node:fs";
import type { BigIntStats } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join, relative, sep } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { FILES_NOT_READY } from "../src/turns/files.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const SAY: ScriptStep[] = [{ type: "say", pieces: ["Got it"] }];
const HEED: ScriptStep[] = [{ type: "heed", saying: "Heard" }];
const NOTES = "made-up notes, all of them\n";

/** Every file under `folder`, by its path there, with its words. */
const tree = (folder: string): Record<string, string> =>
  existsSync(folder)
    ? Object.fromEntries(
        readdirSync(folder, { recursive: true, withFileTypes: true })
          .filter((each) => each.isFile())
          .map((each) => join(each.parentPath, each.name))
          .map((path) => [relative(folder, path).split(sep).join("/"), readFileSync(path, "utf8")]),
      )
    : {};

const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

/**
 * Refuses the engine's renames from, and its removals of, the paths under `task-files` these take,
 * until each is set to undefined. A folder can't go while a file in it can't.
 */
function refusing(rules: {
  rename?: ((path: string) => boolean) | undefined;
  remove?: ((path: string) => boolean) | undefined;
}) {
  const real = { renameSync: fs.renameSync, rmSync: fs.rmSync };
  const refused = { rename: 0, remove: 0 };
  const ours = (path: string) => path.includes(`${sep}task-files${sep}`);
  const refuse = (call: keyof typeof refused, code: string) => {
    refused[call] += 1;
    throw Object.assign(new Error(`${code}: ${call}`), { code });
  };
  fs.renameSync = (from, to) => {
    if (ours(String(from)) && rules.rename?.(String(from))) refuse("rename", "EPERM");
    real.renameSync(from, to);
  };
  fs.rmSync = (path, options) => {
    const at = String(path);
    if (ours(at) && existsSync(at)) {
      const all = fs.statSync(at).isDirectory()
        ? Object.keys(tree(at)).map((each) => join(at, each))
        : [at];
      if (all.some((each) => rules.remove?.(each))) refuse("remove", "EBUSY");
    }
    real.rmSync(path, options);
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  });
  return { rules, refused };
}
const isPart = (path: string) => path.endsWith(".part");

/** Puts `wrap` around the engine's calls of `fs[name]` until the test finishes. */
function around<K extends "copyFileSync" | "renameSync" | "rmSync">(
  name: K,
  wrap: (real: (typeof NodeFs)[K]) => (typeof NodeFs)[K],
) {
  const real = fs[name];
  fs[name] = wrap(real);
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs[name] = real;
    syncBuiltinESMExports();
  });
}

/** The one write time each copy the engine makes is given, so a later write can put it back. */
const COPIED_AT = 1_000_000;
const copiesWrittenAt = () =>
  around("copyFileSync", (real) => (from, to, mode) => {
    real(from, to, mode);
    if (String(to).includes(`${sep}task-files${sep}`)) utimesSync(to, COPIED_AT, COPIED_AT);
  });

/** Each rename waits a few milliseconds, so even a coarse clock tells a copy's making and naming apart. */
const slowRenames = () =>
  around("renameSync", (real) => (from, to) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    real(from, to);
  });

let ids = 0;

/** An engine in `home`, a client of it, and what each of its agent's turns was given. */
async function start(home: string, turns: ScriptStep[][] = []) {
  const agent = new ScriptedAgent({
    turns: [...turns, ...Array.from({ length: 10 }, () => SAY)],
    capabilities: { canSteer: turns.length > 0 },
  });
  const given: string[][] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          given.push((turn.files ?? []).map(({ path }) => readFileSync(path, "utf8")));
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
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  return { engine, given, ...client(peer) };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

function client(peer: Peer) {
  const ask = async (t: "command" | "read" | "call", kind: string, payload: Frame) => {
    const id = `f-${++ids}`;
    peer.send({ t, id, kind, payload });
    return until(
      peer,
      (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"),
    );
  };
  /** A command that must be accepted; the id it made. */
  const run = async (kind: string, payload: Frame) => {
    const result = await ask("command", kind, payload);
    expect(result).toMatchObject({ ok: true });
    return String((result.made as string[] | undefined)?.[0]);
  };
  const statuses = async (taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (f) => f.t === "task.snapshot" && f.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    return shown.turns as Frame[];
  };
  return {
    ask,
    run,
    async newTask() {
      peer.send({ t: "follow", stream: "shell" });
      const botId = await run("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
      const ready = (each: Frame) => each.id === botId && each.status === "ready";
      await until(peer, (f) => f.t === "shell" && (f.bots as Frame[]).some(ready));
      peer.send({ t: "unfollow", stream: "shell" });
      return run("task.create", { botId, title: "Plan" });
    },
    async put(taskId: string, name: string, words = NOTES) {
      const bytes = Buffer.from(words);
      const begun = await ask("call", "file.put.begin", { taskId, name, size: bytes.length });
      const { uploadId } = begun.value as { uploadId: string };
      await ask("call", "file.put.piece", { uploadId, offset: 0, bytes: bytes.toString("base64") });
      const put = await ask("call", "file.put.end", { uploadId });
      return (put.value as { fileId: string }).fileId;
    },
    send: (taskId: string, files: string[] = [], text = "Read") =>
      run("message.send", { taskId, text, files }),
    /** Waits until the task's turns are these; the turns. */
    turns: (taskId: string, ...expected: string[]) =>
      vi.waitFor(async () => {
        const turns = await statuses(taskId);
        expect(turns.map((turn) => turn.status)).toEqual(expected);
        return turns;
      }),
  };
}

const newHome = () => join(tempDir("failed-copies-"), "home");
const copiesOf = (home: string, taskId: string) => join(home, "task-files", taskId);
const NEVER_GIVEN = { status: "failed", failureMessage: FILES_NOT_READY, handed: false };

describe("a message whose files could not all be made ready", () => {
  it("#2112: leaves no copy when the last step of one is refused", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    const { rules, refused } = refusing({ rename: isPart });
    const fileId = await e.put(taskId, "notes.txt");
    const messageId = await e.send(taskId, [fileId]);
    expect(await e.turns(taskId, "failed")).toMatchObject([NEVER_GIVEN]);
    expect(refused.rename).toBe(1);
    expect(readdirSync(copiesOf(home, taskId))).toEqual([]);

    // Try again: the same file is sent whole, and the failed message removed.
    rules.rename = undefined;
    await e.send(taskId, [fileId]);
    await e.turns(taskId, "failed", "finished");
    await e.run("message.delete", { messageId });
    expect(e.given).toEqual([[NOTES]]);
    expect(Object.values(tree(copiesOf(home, taskId)))).toEqual([NOTES]);
  });

  it("#2112: leaves none of its other files' copies, and every copy an earlier turn was given", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    // One name for all of them: each is told apart by more than its name.
    const before = await e.put(taskId, "notes.txt", "given before");
    await e.send(taskId, [before]);
    await e.turns(taskId, "finished");
    const own = copiesOf(home, taskId);
    writeFileSync(join(own, "notes.txt.part"), "the agent's own");
    const kept = { [`${before}/notes.txt`]: "given before", "notes.txt.part": "the agent's own" };
    expect(tree(own)).toEqual(kept);

    const first = await e.put(taskId, "notes.txt", "first");
    const stored = readdirSync(join(home, "files"));
    const second = await e.put(taskId, "notes.txt", "second");
    for (const name of readdirSync(join(home, "files")))
      if (!stored.includes(name)) rmSync(join(home, "files", name));
    // The first copy is named before the second fails, and changed by that as some disks count it.
    slowRenames();
    const messageId = await e.send(taskId, [first, second]);
    expect((await e.turns(taskId, "finished", "failed"))[1]).toMatchObject(NEVER_GIVEN);
    expect(tree(own)).toEqual(kept);
    expect(readdirSync(own).sort()).toEqual([before, "notes.txt.part"].sort());

    await e.run("message.delete", { messageId });
    await e.engine.close();
    const again = await start(home);
    await again.send(taskId);
    await again.turns(taskId, "finished", "finished");
    expect(tree(own)).toEqual(kept);
  });

  for (const how of ["dismissed", "tried again", "requeued and cancelled"] as const)
    it(`#2112: held open and then ${how}, its copy goes once it is let go`, async () => {
      const home = newHome();
      const steer = how === "requeued and cancelled";
      const e = await start(home, steer ? [HEED] : []);
      const taskId = await e.newTask();
      if (steer) {
        await e.send(taskId, [], "First");
        await e.turns(taskId, "running");
      }
      const { rules, refused } = refusing({ rename: isPart, remove: isPart });
      const fileId = await e.put(taskId, "notes.txt");
      const messageId = await e.send(taskId, [fileId]);
      await e.turns(taskId, ...(steer ? ["running", "queued"] : ["failed"]));
      const own = copiesOf(home, taskId);
      expect(tree(own)).toEqual({ [`${fileId}/notes.txt.part`]: NOTES });

      rules.rename = undefined;
      if (how === "tried again") {
        await e.send(taskId, [fileId]);
        await e.turns(taskId, "failed", "finished");
      }
      // Still held: the command does what it says all the same.
      const tried = refused.remove;
      await e.run(steer ? "queued.cancel" : "message.delete", { messageId });
      expect(refused.remove).toBeGreaterThan(tried);
      expect(await e.ask("read", "task.file", { taskId, fileId })).toMatchObject({ ok: false });
      expect(Object.keys(tree(own))).toContain(`${fileId}/notes.txt.part`);

      rules.remove = undefined;
      await e.send(taskId, [], "Go on");
      await vi.waitFor(() => expect(existsSync(join(own, fileId))).toBe(false));
      // What a try again was given stays its agent's.
      expect(Object.values(tree(own))).toEqual(how === "tried again" ? [NOTES] : []);
    });

  it("#2112: let go with nothing more done, its copy goes as the engine closes", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    const { rules } = refusing({ rename: isPart, remove: isPart });
    const messageId = await e.send(taskId, [await e.put(taskId, "notes.txt")]);
    await e.turns(taskId, "failed");
    await e.run("message.delete", { messageId });
    rules.remove = undefined;
    expect(Object.values(tree(copiesOf(home, taskId)))).toEqual([NOTES]);
    await e.engine.close();
    expect(readdirSync(copiesOf(home, taskId))).toEqual([]);
    await start(home);
    expect(readdirSync(copiesOf(home, taskId))).toEqual([]);
  });

  it("#2112: a whole copy left by a failure and given to the turn after it stays that turn's", async () => {
    const home = newHome();
    const e = await start(home, [HEED]);
    const taskId = await e.newTask();
    await e.send(taskId, [], "First");
    await e.turns(taskId, "running");
    const files = [await e.put(taskId, "one.txt", "one"), await e.put(taskId, "two.txt", "two")];
    const { rules } = refusing({
      rename: (path) => path.endsWith("two.txt.part"),
      remove: (path) => path.endsWith("one.txt"),
    });
    await e.send(taskId, files);
    await e.turns(taskId, "running", "queued");
    const own = copiesOf(home, taskId);
    expect(tree(own)).toEqual({ [`${files[0]}/one.txt`]: "one" });

    // It has the same files when its own turn comes: the first copy is there still.
    rules.rename = undefined;
    await e.send(taskId, [], "Go on");
    await e.turns(taskId, "finished", "finished");
    expect(e.given).toEqual([[], ["one", "two"]]);
    rules.remove = undefined;
    await e.send(taskId, [], "Anything else?");
    await e.turns(taskId, "finished", "finished", "finished");
    await e.engine.close();
    expect(tree(own)).toEqual({ [`${files[0]}/one.txt`]: "one", [`${files[1]}/two.txt`]: "two" });
  });

  for (const then of ["still refused its name", "given its name"] as const)
    it(`#2112: given again while its copy is held, as a requeued steer is, and ${then}`, async () => {
      const home = newHome();
      const e = await start(home, [HEED]);
      const taskId = await e.newTask();
      await e.send(taskId, [], "First");
      await e.turns(taskId, "running");
      const { rules } = refusing({ rename: isPart, remove: isPart });
      const fileId = await e.put(taskId, "notes.txt");
      await e.send(taskId, [fileId]);
      await e.turns(taskId, "running", "queued");
      const own = copiesOf(home, taskId);
      expect(tree(own)).toEqual({ [`${fileId}/notes.txt.part`]: NOTES });

      // Its own turn comes while the copy is held still.
      const named = then === "given its name";
      if (named) rules.rename = undefined;
      await e.send(taskId, [], "Go on");
      const turns = await e.turns(taskId, "finished", named ? "finished" : "failed");
      expect(e.given).toEqual(named ? [[], [NOTES]] : [[]]);
      if (!named) expect(turns[1]).toMatchObject(NEVER_GIVEN);

      rules.rename = undefined;
      rules.remove = undefined;
      await e.send(taskId, [], "Anything else?");
      await e.turns(taskId, "finished", named ? "finished" : "failed", "finished");
      await e.engine.close();
      expect(tree(own)).toEqual(named ? { [`${fileId}/notes.txt`]: NOTES } : {});
    });

  it("#2112: what the agent put where a held copy was is never removed for it", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    const { rules } = refusing({ rename: isPart, remove: isPart });
    const names = ["replaced", "written", "beside", "moved"];
    const files: string[] = [];
    for (const name of names) files.push(await e.put(taskId, `${name}.txt`, name));
    const messageIds: string[] = [];
    for (const [n, fileId] of files.entries()) {
      messageIds.push(await e.send(taskId, [fileId]));
      await e.turns(taskId, ...Array<string>(n + 1).fill("failed"));
    }
    const own = copiesOf(home, taskId);
    const [replaced, written, beside, moved] = files.map((id) => join(own, id));
    // Another file of the same length under its name, its bytes changed, one beside it, and its
    // folder moved with a link left where it was.
    writeFileSync(join(own, "new"), "REPLACED");
    renameSync(join(own, "new"), join(replaced!, "replaced.txt.part"));
    writeFileSync(join(written!, "written.txt.part"), "the agent's words");
    writeFileSync(join(beside!, "mine.txt"), "mine");
    const elsewhere = join(tempDir("failed-copies-elsewhere-"), "moved");
    renameSync(moved!, elsewhere);
    symlinkSync(elsewhere, moved!, process.platform === "win32" ? "junction" : "dir");

    rules.remove = undefined;
    for (const messageId of messageIds) await e.run("message.delete", { messageId });
    await e.engine.close();
    expect(tree(elsewhere)).toEqual({ "moved.txt.part": "moved" });
    rmSync(moved!); // The link alone, which a listing may follow.
    expect(tree(own)).toEqual({
      [`${files[0]}/replaced.txt.part`]: "REPLACED",
      [`${files[1]}/written.txt.part`]: "the agent's words",
      [`${files[2]}/mine.txt`]: "mine",
    });
  });

  it("#2112: a held copy the agent wrote over with as many bytes, its write time put back, is the agent's", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    copiesWrittenAt();
    const { rules } = refusing({ rename: isPart, remove: isPart });
    const fileId = await e.put(taskId, "notes.txt");
    const messageId = await e.send(taskId, [fileId]);
    await e.turns(taskId, "failed");
    const part = join(copiesOf(home, taskId), fileId, "notes.txt.part");
    const copied = lstatSync(part, { bigint: true });
    const mine = "x".repeat(NOTES.length);
    writeFileSync(part, mine);
    // A file system's clock can move in steps, so the write time is put back until it has moved.
    let written: BigIntStats;
    const until = Date.now() + 2_000;
    do {
      utimesSync(part, COPIED_AT, COPIED_AT);
      written = lstatSync(part, { bigint: true });
    } while (written.ctimeNs === copied.ctimeNs && Date.now() < until);
    expect([written.ino, written.size, written.mtimeNs]).toEqual([
      copied.ino,
      copied.size,
      copied.mtimeNs,
    ]);
    expect(written.ctimeNs).not.toBe(copied.ctimeNs);

    rules.remove = undefined;
    await e.run("message.delete", { messageId });
    await e.engine.close();
    expect(tree(copiesOf(home, taskId))).toEqual({ [`${fileId}/notes.txt.part`]: mine });
  });

  it("#2112: a copy written to while it is named is no longer taken for the copy", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    copiesWrittenAt();
    const other = "y".repeat(NOTES.length);
    around("renameSync", (real) => (from, to) => {
      if (String(from).endsWith("first.txt.part")) writeFileSync(from, other);
      real(from, to);
    });
    const first = await e.put(taskId, "first.txt");
    const stored = readdirSync(join(home, "files"));
    const second = await e.put(taskId, "second.txt", "second");
    for (const name of readdirSync(join(home, "files")))
      if (!stored.includes(name)) rmSync(join(home, "files", name));
    await e.send(taskId, [first, second]);
    expect(await e.turns(taskId, "failed")).toMatchObject([NEVER_GIVEN]);
    await e.engine.close();
    expect(tree(copiesOf(home, taskId))).toEqual({ [`${first}/first.txt`]: other });
  });

  it("#2112: goes with its task, held as the task is deleted or not", async () => {
    const home = newHome();
    const e = await start(home);
    const taskId = await e.newTask();
    const { rules } = refusing({ rename: isPart, remove: isPart });
    await e.send(taskId, [await e.put(taskId, "notes.txt")]);
    await e.turns(taskId, "failed");
    await e.run("task.delete", { taskId });
    expect(Object.values(tree(copiesOf(home, taskId)))).toEqual([NOTES]);
    rules.remove = undefined;
    await e.engine.close();
    expect(tree(copiesOf(home, taskId))).toEqual({});
    await start(home);
    expect(readdirSync(join(home, "task-files"))).toEqual([]);
  });
});
