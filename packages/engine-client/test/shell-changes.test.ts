import type { ScriptStep } from "@clawtrate/agents";
import { noticesBetween, type ClawtrateState } from "@clawtrate/core";
import type { ShellTask } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { SECRET, serve } from "../../engine/test/socket.ts";
import { listAfter } from "../src/fold/shell-changes.ts";
import { foldShell } from "../src/fold/shell.ts";
import {
  bot,
  connected,
  engine,
  peer,
  SECRET as OTHER,
  stamp,
  until,
  type Peer,
} from "./engine.ts";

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
    /** Both apps have every chat as its run left it: a chat is listed before its run is over. */
    const settled = () =>
      Promise.all(
        [other, me].map(({ client }) =>
          until(client, ({ tasksByBot }) =>
            tasksByBot[botId]!.every((task) => task.isMain || task.status === "done"),
          ),
        ),
      );
    await settled();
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
      await settled();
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

  describe("with a long list, on an app that shows part of one", () => {
    type Sent = Record<string, unknown>;
    /** An engine with 300 chats, and a client of an app that takes them all at once. */
    async function long() {
      const record = testRecord();
      let commands = 0;
      const run = (kind: string, payload: Sent, at = 1000) =>
        record.commit({ id: `cmd-${++commands}`, kind, payload, at });
      const made = Array.from({ length: 300 }, (_, n) =>
        taskIdOf(run("task.create", { botId: "bot-1", title: `Chat ${n}` }, 1000 + n)),
      );
      const address = `ws://127.0.0.1:${(await serve(record)).port}/ws`;
      const whole = await peer(address, { credential: SECRET });
      await until(whole.client, () => titles(whole, "bot-1")?.length === 300);
      return { run, made, address, whole };
    }
    const count = (me: Peer) => titles(me, "bot-1")?.length ?? 0;
    const asks = (me: Peer) =>
      me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.t === "more")).length;

    it("#8767: shows the newest chats first, says the list isn't read until all came, and then has what the engine lists", async () => {
      const { address, whole } = await long();
      const me = await peer(address, { credential: SECRET, showsPartList: true });
      const seen: [number, ClawtrateState["discovery"]][] = [];
      me.client.store.subscribe(
        (state) => count(me) > 0 && seen.push([count(me), state.discovery]),
      );
      await until(me.client, (state) => state.discovery.status === "ready");
      const parts = seen.filter(([, { partial }]) => partial);
      expect(parts[0]![0]).toBeLessThan(300);
      expect(new Set(parts.map(([n]) => n)).size).toBeGreaterThan(1);
      for (const [, discovery] of parts)
        expect(discovery).toMatchObject({
          ...{ status: "loading", tasksRead: null },
          botsRead: { connectedAt: me.client.state.connection.connectedAt },
        });
      expect(seen.filter(([, { partial }]) => !partial).map(([n]) => n)).toEqual([300]);
      expect(me.client.state.tasksByBot).toEqual(whole.client.state.tasksByBot);
      expect(asks(me)).toBe(new Set(parts.map(([n]) => n)).size);
    });

    it("#8767: asks for one part at a time, so an opened chat comes before the next one", async () => {
      const { address, made } = await long();
      const got: unknown[] = [];
      const me = await peer(address, {
        credential: SECRET,
        showsPartList: true,
        reshape: (frame) => void got.push(frame.t),
      });
      me.hold.when = (frame) => frame.t === "shell";
      await vi.waitFor(() => expect(me.hold.frames).toHaveLength(1));
      me.hold.when = null;
      // The person opens the oldest one, which isn't listed yet, while the first part is read.
      me.client.follow(made[0]!, true);
      me.hold.frames[0]!.deliver();
      await until(me.client, (state) => state.discovery.status === "ready");
      const order = got.filter((t) => t === "shell" || t === "task.snapshot");
      expect(order.slice(0, 3)).toEqual(["shell", "task.snapshot", "shell"]);
    });

    it("#8767: after a break in the middle it goes on, is sent nothing twice, and has the right list and marks", async () => {
      const { address, whole, run, made } = await long();
      const shells: Sent[] = [];
      let stop = true;
      const me = await peer(address, {
        credential: SECRET,
        showsPartList: true,
        reshape: (frame) => void (frame.t === "shell" && shells.push(frame)),
        withhold: (frame) => stop && frame.t === "more",
      });
      await until(me.client, (state) => state.discovery.partial);
      const first = count(me);
      const back = async (meanwhile: () => void) => {
        me.client.pause();
        await me.sockets.at(-1)!.closed;
        meanwhile();
        shells.length = 0;
        me.client.retry();
        await vi.waitFor(() => expect(shells).not.toHaveLength(0));
      };
      stop = false;
      await back(() => {
        // Still what it was: not a list that was read, and none of its chats gone.
        expect(count(me)).toBe(first);
        expect(me.client.state.discovery.tasksRead).toBeNull();
        run("task.rename", { taskId: made[299], title: "Trip" });
        run("task.archive", { taskId: made[298] });
        run("task.archive", { taskId: made[1] });
      });
      await until(me.client, (state) => state.discovery.status === "ready");
      await until(whole.client, () => count(whole) === 298);
      expect(me.client.state.tasksByBot).toEqual(whole.client.state.tasksByBot);
      const sent = shells.flatMap((shell) => shell.tasks as ShellTask[]);
      expect(sent).toHaveLength(298 - (first - 2));
      // Whole by now: what changed since comes at once, and nothing else.
      await back(() => run("task.rename", { taskId: made[2], title: "Tour" }));
      await until(me.client, () => titles(me, "bot-1")?.includes("Tour"));
      expect(shells[0]!.tasks).toMatchObject([{ title: "Tour" }]);
      expect(follows(me).map((follow) => "pages" in follow)).toEqual([true, true, false]);
    });

    it("#8767: an app that asked again after a missed list, one with an older engine and one that doesn't show part of a list get the whole one", async () => {
      const { address, run, made } = await long();
      const older = await peer(address, {
        credential: SECRET,
        showsPartList: true,
        reshape: (frame) => void (frame.t === "welcome" && delete frame.shellPages),
      });
      const seen = new Set<number>();
      older.client.store.subscribe(() => seen.add(count(older)));
      await until(older.client, (state) => state.discovery.status === "ready");
      expect([...seen].filter(Boolean)).toEqual([300]);
      const plain = await peer(address, { credential: SECRET });
      await until(plain.client, (state) => state.discovery.status === "ready");
      expect(asks(older) + asks(plain)).toBe(0);
      for (const each of [older, plain])
        for (const follow of follows(each)) expect(follow).not.toHaveProperty("pages");
      let miss = true;
      const me = await peer(address, {
        credential: SECRET,
        showsPartList: true,
        drop: (frame) => miss && frame.changed !== undefined && !(miss = false),
      });
      await until(me.client, (state) => state.discovery.partial);
      await vi.waitFor(() => expect(miss).toBe(false));
      run("task.rename", { taskId: made[0], title: "Trip" });
      await until(me.client, (state) => state.discovery.status === "ready");
      expect(count(me)).toBe(300);
      expect(titles(me, "bot-1")).toContain("Trip");
    });

    it("#8767: an engine that went back to a version without parts in the middle sends the rest, and the list is read", async () => {
      const { address } = await long();
      let older = false;
      const me = await peer(address, {
        credential: SECRET,
        showsPartList: true,
        reshape: (frame) => void (older && frame.t === "welcome" && delete frame.shellPages),
        withhold: (frame) => !older && frame.t === "more",
      });
      await until(me.client, (state) => state.discovery.partial);
      older = true;
      me.client.pause();
      await me.sockets[0]!.closed;
      me.client.retry();
      await until(me.client, () => count(me) === 300);
      expect(me.client.state.discovery).toMatchObject({ status: "ready", partial: false });
      expect(follows(me).at(-1)).not.toHaveProperty("pages");
    });

    it("#8767: an app that goes to another engine doesn't say what it holds of the one before", async () => {
      const { address } = await long();
      const me = await peer(address, { credential: SECRET, showsPartList: true });
      await until(me.client, (state) => state.discovery.status === "ready");
      const other = await engine([]);
      await me.client.connect({ url: other.address, token: OTHER });
      await until(me.client, (state) => state.connection.gatewayId === other.engineId);
      expect(follows(me).at(-1)).toMatchObject({ holds: "", pages: [] });
    });

    it("#8767: whatever changes while apps leave and come back, each ends with the list a fresh app gets", async () => {
      const { address, run, made } = await long();
      // The same run each time: a failure can be looked at again.
      let seed = 7;
      const pick = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
      const peers = [
        await peer(address, { credential: SECRET, showsPartList: true }),
        await peer(address, { credential: SECRET, showsPartList: true }),
        await peer(address, { credential: SECRET }),
      ];
      const settled = new Set<string>();
      let at = 5000;
      const change = () => {
        const taskId = made[pick(made.length)]!;
        const gone = settled.has(taskId);
        at += 1;
        switch (gone ? 0 : pick(6)) {
          case 0:
            run(gone ? "task.restore" : "task.archive", { taskId }, at);
            return void (gone ? settled.delete(taskId) : settled.add(taskId));
          case 1:
            return void run("task.pin", { taskId, pinned: pick(2) === 0 }, at);
          case 2:
            return void run("task.rename", { taskId, title: `Name ${at}` }, at);
          case 3:
            return void run("message.send", { taskId, text: `Say ${at}` }, at);
          default:
            return void made.push(taskIdOf(run("task.create", { botId: "bot-1" }, at)));
        }
      };
      for (let round = 0; round < 40; round++) {
        const me = peers[pick(peers.length)]!;
        const socket = me.sockets.at(-1)!;
        // Wherever it is by then: before the list, in the middle of it, or done.
        for (let turns = pick(12); turns > 0; turns--) await new Promise(setImmediate);
        me.client.pause();
        await socket.closed;
        for (let left = pick(8); left > 0; left--) change();
        me.client.retry();
        change();
      }
      const fresh = await peer(address, { credential: SECRET });
      await until(fresh.client, (state) => state.discovery.status === "ready");
      for (const { client } of peers) {
        await until(
          client,
          (state) =>
            state.discovery.status === "ready" &&
            client.shellSequence >= fresh.client.shellSequence,
        );
        expect(client.state.tasksByBot).toEqual(fresh.client.state.tasksByBot);
      }
    });

    it("#8767: chats that come with the rest are no news", async () => {
      const { address, run, made } = await long();
      const [sent] = run("message.send", { taskId: made[0], text: "Go" }, 1).events;
      run("turn.begin", { turnId: sent!.payload.startsTurn, canSteer: false }, 1);
      run("turn.end", { turnId: sent!.payload.startsTurn, status: "finished" }, 1);
      const me = await peer(address, { credential: SECRET, showsPartList: true });
      const notices: unknown[] = [];
      let before = me.client.state;
      me.client.store.subscribe((state) => {
        notices.push(
          ...noticesBetween(before, state, { onScreenBot: null, focused: false, off: [] }),
        );
        before = state;
      });
      await until(me.client, (state) => state.discovery.status === "ready");
      expect(notices).toEqual([]);
    });
  });
});
