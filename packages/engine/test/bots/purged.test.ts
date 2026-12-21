// `bot.purged` on the socket: where a bot deleted for good left its folder, told to the
// connections that manage, before the shell that no longer lists the bot.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  ENGINE_PROTOCOL,
  type EngineRecord,
  type Scope,
  type TrashPlace,
} from "../../src/index.ts";
import { testRecord } from "../helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "../socket.ts";

/** A session the record holds with `scopes`, and its token; the record is served after. */
function session(record: EngineRecord, scopes: Scope[]): string {
  const token = randomBytes(32).toString("base64url");
  const rows = record.deviceRows();
  rows.setSharing(true);
  rows.insert({
    id: randomUUID(),
    name: scopes.join(" "),
    scopes,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    host: null,
    createdAt: 0,
    lastSeenAt: 0,
    claimed: true,
    pushAddress: null,
    pushChoices: null,
    pushKey: null,
  });
  return token;
}

/** A peer that follows the shell, once its first shell has come. */
async function following(peer: Peer): Promise<Peer> {
  peer.send({ t: "follow", stream: "shell" });
  while ((await peer.next()).t !== "shell");
  return peer;
}

async function device(port: number, token: string): Promise<Peer> {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  expect((await peer.next()).t).toBe("welcome");
  return following(peer);
}

/**
 * What a peer was sent, up to the answer to a ping it sends now, of the bot: each `bot.purged`,
 * and for each shell whether it lists the bot.
 */
async function told(peer: Peer, botId: string): Promise<Frame[]> {
  peer.send({ t: "ping" });
  const seen: Frame[] = [];
  for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next()) {
    if (frame.t === "bot.purged") seen.push(frame);
    if (frame.t === "shell") {
      const bots = frame.bots as { id: string }[];
      seen.push({ shell: bots.some((bot) => bot.id === botId) });
    }
  }
  return seen;
}

/** An engine whose bots' folders go to `trash`, the owner, a `manage` device and a reader. */
async function engine(trash?: TrashPlace) {
  const record = testRecord();
  const root = tempDir("bots-");
  const manager = session(record, ["read", "operate", "manage"]);
  const reader = session(record, ["read"]);
  const worker = record.startWorker({
    handlers: botEffectHandlers(record, root, undefined, trash),
  });
  // The sessions were last seen at 0: a clock there keeps them current.
  const { port } = await serve(record, { clock: manualClock() });
  const me = await following(await owner(port));
  let n = 0;
  const command = async (kind: string, payload: Frame) => {
    const id = `c-${++n}`;
    me.send({ t: "command", id, kind, payload });
    for (let frame = await me.next(); ; frame = await me.next()) {
      if (frame.t === "result" && frame.id === id) {
        expect(frame).toMatchObject({ ok: true });
        return frame;
      }
    }
  };
  const { made } = await command("bot.create", {
    name: "Notes",
    job: "Keeps notes.",
    agent: "codex",
  });
  const [botId, taskId] = made as [string, string];
  await worker.drain();
  await command("bot.remove", { botId });
  await worker.drain();
  const peers = {
    me,
    manager: await device(port, manager),
    reader: await device(port, reader),
  };
  for (const peer of Object.values(peers)) await told(peer, botId);
  return {
    root,
    botId,
    taskId,
    peers,
    command,
    async purge() {
      await command("bot.purge", { botId });
      await worker.drain();
    },
    /** Another bot, made, removed and deleted for good. */
    async purgeAnother(name: string) {
      const made = await command("bot.create", { name, job: "Keeps notes.", agent: "codex" });
      const other = (made.made as string[])[0] as string;
      await worker.drain();
      await command("bot.remove", { botId: other });
      await worker.drain();
      await command("bot.purge", { botId: other });
      await worker.drain();
    },
  };
}

describe("bot.purged", () => {
  // The purge's command leaves the bot listed (as removed) until the frame; the shell after it
  // no longer lists it.
  const listed = { shell: true };
  const gone = { shell: false };

  it("tells the owner and a manage device the folder went to the Trash, before the shell drops the bot", async () => {
    const home = tempDir("home-");
    mkdirSync(join(home, ".Trash"));
    const e = await engine({ platform: "darwin", home, env: {} });
    await e.purge();
    const purged = { t: "bot.purged", botId: e.botId, folder: "trash" };
    expect(await told(e.peers.me, e.botId)).toEqual([listed, purged, gone]);
    expect(await told(e.peers.manager, e.botId)).toEqual([listed, purged, gone]);
    expect(await told(e.peers.reader, e.botId)).toEqual([listed, gone]);
    expect(readdirSync(join(home, ".Trash"))).toEqual([e.botId]);
  });

  it("says the folder was deleted where there is no Trash", async () => {
    const home = tempDir("home-");
    for (const trash of [undefined, { platform: "darwin" as const, home, env: {} }]) {
      const e = await engine(trash);
      await e.purge();
      const purged = { t: "bot.purged", botId: e.botId, folder: "deleted" };
      expect(await told(e.peers.me, e.botId)).toEqual([listed, purged, gone]);
      expect(await told(e.peers.manager, e.botId)).toEqual([listed, purged, gone]);
      expect(await told(e.peers.reader, e.botId)).toEqual([listed, gone]);
      expect(readdirSync(join(e.root, ".removed"))).toEqual([]);
    }
    expect(readdirSync(home)).toEqual([]);
  });

  it("#157: a task it took is gone for whoever follows it, and for a follow from where they were", async () => {
    const e = await engine();
    const { reader, manager } = e.peers;
    // Another bot's task, archived: the purge leaves it be.
    const { made } = await e.command("task.create", { botId: "bot-1", title: "Kept" });
    const kept = (made as string[])[0]!;
    await e.command("task.archive", { taskId: kept });

    /**
     * What came of each task to `peer`, up to the answer to a ping it sends now: every follow it
     * sent before is answered by then, as the socket answers in order.
     */
    const ofTasks = async (peer: Peer = reader) => {
      peer.send({ t: "ping" });
      const seen: Record<string, Frame[]> = { [e.taskId]: [], [kept]: [] };
      for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next()) {
        if (typeof frame.taskId === "string") seen[frame.taskId]?.push(frame);
      }
      return seen;
    };
    reader.send({ t: "follow", stream: "task", taskId: e.taskId });
    reader.send({ t: "follow", stream: "task", taskId: kept });
    const before = await ofTasks();
    const held = before[e.taskId]![0]!;
    expect(held).toMatchObject({ t: "task.snapshot", task: { id: e.taskId } });
    const keptHeld = before[kept]![0]!;
    expect(keptHeld).toMatchObject({ t: "task.snapshot", task: { id: kept } });
    await e.purge();

    const gone = { t: "task.snapshot", taskId: e.taskId, task: null, messages: [], turns: [] };
    expect(await ofTasks()).toMatchObject({ [e.taskId]: [gone], [kept]: [] });
    // Followed again from what each held, as after a drop: gone, not "nothing since"; the other
    // task's events since. Another connection follows the gone task afresh.
    reader.send({ t: "follow", stream: "task", taskId: e.taskId, after: held.sequence });
    reader.send({ t: "follow", stream: "task", taskId: kept, after: keptHeld.sequence });
    expect(await ofTasks()).toMatchObject({
      [e.taskId]: [gone],
      [kept]: [{ t: "task.events", events: [] }],
    });
    manager.send({ t: "follow", stream: "task", taskId: e.taskId });
    expect(await ofTasks(manager)).toMatchObject({ [e.taskId]: [gone], [kept]: [] });

    // The other task's news still comes. A gone task is followed no more: another bot's purge
    // says nothing more of it, to either connection.
    await e.command("task.rename", { taskId: kept, title: "Still kept" });
    await e.purgeAnother("Other");
    const titled = { kind: "task.titled", payload: { title: "Still kept" } };
    expect(await ofTasks()).toMatchObject({
      [e.taskId]: [],
      [kept]: [{ t: "task.events", events: [titled] }],
    });
    expect(await ofTasks(manager)).toMatchObject({ [e.taskId]: [], [kept]: [] });
  });
});
