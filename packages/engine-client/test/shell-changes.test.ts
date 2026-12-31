import type { ScriptStep } from "@clawtrate/agents";
import { noticesBetween, type ClawtrateState } from "@clawtrate/core";
import type { ShellTask } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { SECRET, serve } from "../../engine/test/socket.ts";
import { listAfter } from "../src/fold/shell-changes.ts";
import { foldShell } from "../src/fold/shell.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const row = (id: string, title = id) => ({ id, title }) as ShellTask;
const titles = (me: Peer, botId: string) =>
  me.client.state.tasksByBot[botId]?.filter((task) => !task.isMain).map((task) => task.title);
const follows = (me: Peer) =>
  me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.stream === "shell"));
/** Every message gets one short answer. */
const ONE = [[{ type: "say", pieces: ["Yes."] }]] satisfies ScriptStep[][];
/** Makes a chat, and waits until the app lists it. */
async function chat(me: Peer, botId: string, label: string) {
  await me.apply({ type: "createTask", botId, text: "Hi", label });
  await until(me.client, () => titles(me, botId)?.includes(label));
}

describe("the list of chats put together from what changed", () => {
  it("#5332: holds what the engine lists, whatever was made, changed, moved or taken away", () => {
    // Every order of up to four chats, to every other, each either as it was or changed.
    const orders = (left: string[]): string[][] => [
      [],
      ...left.flatMap((id) => orders(left.filter((each) => each !== id)).map((o) => [id, ...o])),
    ];
    const lists = orders(["a", "b", "c", "d"]);
    for (const was of lists)
      for (const now of lists) {
        const held = was.map((id) => row(id));
        // Those that keep their order among themselves needn't be sent: here all but the moved.
        const stay = now.filter((id) => was.includes(id));
        const kept = stay.join() === was.filter((id) => now.includes(id)).join() ? stay : [];
        const list = now.map((id) =>
          kept.includes(id) && id !== "b"
            ? held.find((task) => task.id === id)!
            : row(id, `${id}2`),
        );
        const at = [...list.keys()].filter((place) => !held.includes(list[place]!));
        const gone = was.filter((id) => !now.includes(id));
        const tasks = at.map((place) => list[place]!);
        const changed = { nth: 3, at, gone, of: list.length };
        const before = { tasks: held, nth: 2 };
        expect(listAfter(before, { tasks, changed })).toEqual({ tasks: list, nth: 3 });
        for (const wrong of [{ of: list.length + 1 }, { nth: 2 }, { nth: 4 }])
          expect(listAfter(before, { tasks, changed: { ...changed, ...wrong } })).toBeUndefined();
      }
    const none = { nth: 1, at: [], gone: [], of: 0 };
    expect(listAfter(undefined, { tasks: [], changed: none })).toBeUndefined();
    const whole = { tasks: [row("b")], nth: 0 };
    expect(listAfter({ tasks: [row("a")], nth: 5 }, { tasks: whole.tasks })).toEqual(whole);
  });

  it("#5332: this app with an engine from before it doesn't ask for changes, and shows every chat", async () => {
    const { address } = await engine(ONE);
    const me = await peer(address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.shellChanges;
        expect(frame).not.toHaveProperty("changed");
      },
    });
    const botId = await bot(me);
    for (const label of ["One", "Two", "Three"]) await chat(me, botId, label);
    expect(titles(me, botId)).toEqual(["Three", "Two", "One"]);
    expect(follows(me)).toEqual([expect.not.objectContaining({ changes: true })]);
  });

  it("#5332: an app from before it with this engine gets whole lists, and shows every chat, beside this app", async () => {
    const { address } = await engine(ONE);
    const older = await peer(address, {
      rewrite(frame) {
        if (frame.t !== "follow") return;
        delete frame.changes;
        delete frame.holds;
      },
      reshape: (frame) => expect(frame).not.toHaveProperty("changed"),
    });
    const botId = await bot(older);
    let changes = 0;
    const me = await peer(address, { reshape: (frame) => void (changes += frame.changed ? 1 : 0) });
    await connected(me.client);
    for (const label of ["One", "Two"]) await chat(older, botId, label);
    await chat(me, botId, "Three");
    for (const each of [older, me]) {
      await until(each.client, () => titles(each, botId)?.length === 3);
      expect(titles(each, botId)).toEqual(["Three", "Two", "One"]);
    }
    expect(changes).toBeGreaterThan(0);
    expect(follows(me)).toEqual([expect.objectContaining({ changes: true })]);
  });

  it("#5332: an app that missed a list asks for the whole one, and has what it missed", async () => {
    const { address } = await engine(ONE);
    let miss = false;
    const [me, other] = [
      await peer(address, {
        drop: (frame) => miss && frame.changed !== undefined && !(miss = false),
      }),
      await peer(address),
    ];
    const botId = await bot(me);
    await chat(me, botId, "One");
    await until(other.client, () => titles(other, botId)?.length === 1);
    const key = other.client.state.tasksByBot[botId]!.find((task) => !task.isMain)!.key;
    miss = true;
    const rename = (label: string) =>
      other.apply({ type: "renameTask", key, label, stamp: stamp(other.client) });
    await rename("Missed");
    await vi.waitFor(() => expect(miss).toBe(false));
    expect(follows(me)).toHaveLength(1);
    // As many chats as before: only the count of the lists tells that one is missing.
    await other.apply({ type: "pinTask", key, pinned: true, stamp: stamp(other.client) });
    await until(me.client, () => titles(me, botId)?.join() === "Missed");
    expect(follows(me)).toHaveLength(2);
  });

  it("#5332: an app that comes to another list than the engine's asks once for the whole one, and shows no wrong one", async () => {
    const { address } = await engine(ONE);
    let wrong = 0;
    const me = await peer(address, {
      reshape(frame) {
        const changed = frame.changed as { of: number } | undefined;
        if (changed && wrong > 0) {
          wrong -= 1;
          changed.of += 1;
        }
      },
    });
    const botId = await bot(me);
    await chat(me, botId, "One");
    expect(follows(me)).toHaveLength(1);
    wrong = 2;
    const seen = new Set<string>();
    me.client.store.subscribe(() => seen.add(String(titles(me, botId))));
    await chat(me, botId, "Two");
    expect(titles(me, botId)).toEqual(["Two", "One"]);
    expect([...seen].every((list) => list === "One" || list === "Two,One")).toBe(true);
    expect(follows(me).length).toBeLessThanOrEqual(3);
    // Back to what changed alone, and right.
    wrong = 0;
    const asked = follows(me).length;
    await chat(me, botId, "Three");
    expect(titles(me, botId)).toEqual(["Three", "Two", "One"]);
    expect(follows(me)).toHaveLength(asked);
  });

  it("#5332: after a lost connection the app holds the whole list again", async () => {
    const { address } = await engine(ONE);
    const [me, other] = [await peer(address), await peer(address)];
    const botId = await bot(me);
    await chat(me, botId, "One");
    await until(other.client, () => titles(other, botId)?.length === 1);
    other.sockets[0]!.socket.terminate();
    await other.sockets[0]!.closed;
    await chat(me, botId, "Two");
    await until(other.client, (state) => state.connection.status !== "connected");
    other.clock.advance(60_000);
    await until(other.client, () => titles(other, botId)?.length === 2);
    expect(titles(other, botId)).toEqual(["Two", "One"]);
    await chat(me, botId, "Three");
    await until(other.client, () => titles(other, botId)?.length === 3);
    expect(titles(other, botId)).toEqual(["Three", "Two", "One"]);
  });

  it("#8697: back after a break the app is sent only the chats that changed, and lists what the engine does", async () => {
    const { address } = await engine(ONE);
    const other = await peer(address);
    const shells: Record<string, unknown>[] = [];
    const me = await peer(address, {
      reshape: (frame) => void (frame.t === "shell" && shells.push(frame)),
    });
    const botId = await bot(other);
    for (const label of ["One", "Two", "Three"]) await chat(other, botId, label);
    await until(me.client, () => titles(me, botId)?.length === 3);
    const keyOf = (title: string) =>
      other.client.state.tasksByBot[botId]!.find((task) => task.title === title)!.key;
    const away = async (meanwhile: () => Promise<unknown>) => {
      me.client.pause();
      await me.sockets.at(-1)!.closed;
      await meanwhile();
      shells.length = 0;
      me.client.retry();
      await vi.waitFor(() => expect(shells).not.toHaveLength(0));
      await until(me.client, () => titles(me, botId)?.join() === titles(other, botId)?.join());
      expect(me.client.state.tasksByBot).toEqual(other.client.state.tasksByBot);
      return shells[0]!.tasks;
    };
    expect(await away(async () => {})).toEqual([]);
    const as = { stamp: stamp(other.client) };
    expect(
      await away(async () => {
        await other.apply({ type: "renameTask", key: keyOf("Two"), label: "Second", ...as });
        await other.apply({ type: "archiveTask", key: keyOf("Three"), stop: false, ...as });
        await chat(other, botId, "Four");
      }),
    ).toMatchObject([{ title: "Four" }, { title: "Second" }]);
    expect(titles(me, botId)).toEqual(["Four", "Second", "One"]);
    // What comes next goes into the list put together so.
    await chat(me, botId, "Five");
    expect(titles(me, botId)).toEqual(["Five", "Four", "Second", "One"]);
    expect(follows(me)).toHaveLength(3);
  });

  it("#8697: an app with an engine from before it asks for the whole list after a break", async () => {
    const { address } = await engine(ONE);
    const me = await peer(address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.shellMarks;
        expect(frame).not.toHaveProperty("marks");
      },
    });
    const botId = await bot(me);
    await chat(me, botId, "One");
    me.client.pause();
    await me.sockets[0]!.closed;
    me.client.retry();
    await until(me.client, (state) => state.connection.status === "connected");
    await chat(me, botId, "Two");
    expect(titles(me, botId)).toEqual(["Two", "One"]);
    expect(follows(me)).toHaveLength(2);
    for (const follow of follows(me)) expect(follow).not.toHaveProperty("holds");
  });

  it("#5332: a run that began and ended between two lists notifies, in a new chat and in one finished before", async () => {
    const record = testRecord();
    let commands = 0;
    const run = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `cmd-${++commands}`, kind, payload, at: 1000 });
    const whole = (taskId: string, status = "finished") => {
      const [sent] = run("message.send", { taskId, text: "Go" }).events;
      const turnId = sent!.payload.startsTurn;
      run("turn.begin", { turnId, canSteer: false });
      run("turn.end", { turnId, status, ...(status === "failed" && { error: "No." }) });
    };
    const create = () => taskIdOf(run("task.create", { botId: "bot-1" }));
    const [done, failed, away] = [create(), create(), create()];
    whole(done);
    whole(failed, "failed");
    whole(away);
    run("task.archive", { taskId: away });
    const { port } = await serve(record);
    const me = await peer(`ws://127.0.0.1:${port}/ws`, { credential: SECRET });
    const notices: string[][] = [];
    let before: ClawtrateState | undefined;
    me.client.store.subscribe((state) => {
      if (before && me.client.handlingEvent())
        for (const { taskKey, event } of noticesBetween(before, state, {
          onScreenBot: null,
          focused: false,
          off: [],
        }))
          notices.push([taskKey, event]);
      before = state;
    });
    await until(me.client, (state) => state.tasksByBot["bot-1"]?.length === 2);
    expect(notices).toEqual([]);
    // Nothing goes out before all of it is in the record.
    whole(done);
    whole(failed, "failed");
    const made = create();
    whole(made);
    run("task.restore", { taskId: away });
    await until(me.client, (state) => state.tasksByBot["bot-1"]?.length === 4);
    expect(notices.toSorted()).toEqual(
      [
        [done, "finished"],
        [failed, "failed"],
        [made, "finished"],
      ].toSorted(),
    );
    // Named by itself, too, in a list where every chat stands as it did.
    const { state } = me.client;
    const shell = { ...record.shell(1000), changed: { nth: 1, at: [], gone: [], of: 4 } };
    const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
    const settled = foldShell(state, shell, read);
    expect(foldShell(settled, shell, read)).toBe(settled);
    const told = foldShell(
      settled,
      { ...shell, changed: { ...shell.changed, news: [failed] } },
      read,
    );
    expect(told.taskNews).toEqual([failed]);
    run("task.rename", { taskId: done, title: "Trip" });
    await until(me.client, (state) => state.tasksByBot["bot-1"]?.some((t) => t.title === "Trip"));
    expect(notices).toHaveLength(3);
  });
});
