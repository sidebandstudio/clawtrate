import { describe, expect, it } from "vitest";
import type { EngineRecord, ShellTask } from "../src/index.ts";
import { PART_CHARS } from "../src/server.ts";
import { decodeClientFrame } from "../src/wire/frames.ts";
import { appSetUp } from "./app-record.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Frame, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });
const chats = (record: EngineRecord, count: number, botId = "bot-1") =>
  Array.from({ length: count }, (_, n) =>
    taskIdOf(run(record, "task.create", { botId, title: `Chat ${n}` }, 1000 + n)),
  );
const FOLLOW = { t: "follow", stream: "shell" };

/** The shells `peer` was sent up to now: all of them come before the answer to a ping. */
async function shells(peer: Peer): Promise<Frame[]> {
  peer.send({ t: "ping" });
  const frames: Frame[] = [];
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "pong") return frames;
    if (frame.t === "shell") frames.push(frame);
  }
}
const ids = (shell: Frame) => (shell.tasks as ShellTask[]).map(({ id }) => id);

describe("a shell with only what changed", () => {
  it("#7457: an older owner connection cannot take the widget version out of another owner's shell", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    const older = await owner(port);
    const current = await owner(port);
    older.send({ ...FOLLOW, changes: true });
    current.send({ ...FOLLOW, changes: true, widgets: true });
    await shells(older);
    await shells(current);
    chats(record, 1);
    expect((await shells(older))[0]).not.toHaveProperty("widgetVersion");
    const [change] = await shells(current);
    expect(change).not.toHaveProperty("widgets");
    expect(change?.widgetVersion).toBeDefined();
  });

  it("#7457: removing or restoring a bot sends a new widget list only if it had widgets", async () => {
    const s = await appSetUp();
    const design = { name: "Next", sizes: { small: { type: "text", text: "Garden" } } };
    const id = s.ok("widget.make", {
      botId: "pip",
      taskId: s.taskId,
      design,
      data: { values: {} },
    });
    const peer = await owner((await serve(s.record())).port);
    peer.send({ ...FOLLOW, widgets: true, changes: true });
    const lists = async () =>
      (await shells(peer)).flatMap((frame) => (frame.widgets ? [frame.widgets] : []));
    expect(await lists()).toMatchObject([[{ id }]]);
    const main = s.record().view((state) => state.mainTask("pip")!.id);
    s.ok("task.delete", { taskId: s.taskId });
    expect(await lists()).toMatchObject([[{ id, taskId: main }]]);
    expect(s.record().view((state) => state.widgetsFor("pip")[0]?.taskId)).toBe(main);
    await s.settled("bot.remove", { botId: "june" });
    expect(await lists()).toEqual([]);
    await s.settled("bot.remove", { botId: "pip" });
    expect(await lists()).toEqual([[]]);
    await s.settled("bot.restore", { botId: "pip" });
    expect(await lists()).toMatchObject([[{ id }]]);
  });

  it("#8697: an app back after a break is sent the chats it doesn't hold as they are, however long it was away", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const made = chats(record, 300);
    const first = await serve(record);
    const peer = await owner(first.port);
    peer.send({ ...FOLLOW, changes: true, holds: "" });
    const [whole] = await shells(peer);
    expect(ids(whole!)).toHaveLength(300);
    const holds = whole!.marks as string;
    // The engine starts anew meanwhile: it keeps nothing of what it sent.
    await first.close();
    run(record, "task.rename", { taskId: made[7], title: "Trip" });
    run(record, "task.archive", { taskId: made[100] });
    const [added] = chats(record, 1);
    const { port } = await serve(record);
    const back = await owner(port);
    back.send({ ...FOLLOW, changes: true, holds });
    const [sent] = await shells(back);
    expect(new Set(ids(sent!))).toEqual(new Set([made[7], added]));
    const held = ids(whole!);
    expect(sent!.changed).toMatchObject({
      nth: 1,
      gone: [],
      lost: [held.indexOf(made[100]!), held.indexOf(made[7]!)].toSorted((a, b) => a - b),
      of: 300,
    });
    expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(whole).length / 20);
    // From then on as any other.
    run(record, "task.rename", { taskId: made[8], title: "Tour" });
    const [next] = await shells(back);
    expect(ids(next!)).toEqual([made[8]]);
    expect(next!.changed).toMatchObject({ nth: 2, gone: [], of: 300 });
    expect(next!.marks).toHaveLength(holds.length / 300);
  });

  it("#8697: an app that holds the chats in another order is sent all of them", async () => {
    const record = testRecord();
    chats(record, 3);
    const { port } = await serve(record);
    const peer = await owner(port);
    peer.send({ ...FOLLOW, changes: true, holds: "" });
    const [whole] = await shells(peer);
    const marks = (whole!.marks as string).match(/.{8}/g)!;
    peer.send({ ...FOLLOW, changes: true, holds: marks.toReversed().join("") });
    expect(await shells(peer)).toEqual([whole]);
  });

  it("#8697: only an app that says what it holds is sent marks", async () => {
    const record = testRecord();
    const [taskId] = chats(record, 2);
    const { port } = await serve(record);
    expect((await owner(port, null)).texts.join("")).toContain('"shellMarks":true');
    const [older, current] = [await owner(port), await owner(port)];
    older.send({ ...FOLLOW, changes: true });
    current.send({ ...FOLLOW, changes: true, holds: "" });
    expect((await shells(older))[0]).not.toHaveProperty("marks");
    expect((await shells(current))[0]).toHaveProperty("marks");
    run(record, "task.rename", { taskId, title: "Trip" });
    expect((await shells(older))[0]).not.toHaveProperty("marks");
    const decoded = (frame: Frame) => decodeClientFrame(JSON.stringify(frame));
    const asked = { ...FOLLOW, changes: true, holds: "abcd-_12" };
    expect(decoded(asked)).toEqual(asked);
    for (const holds of ["abc", "abcd+/12", 8, null])
      expect(() => decoded({ ...asked, holds })).toThrow();
    expect(() => decoded({ ...FOLLOW, holds: "" })).toThrow();
  });

  describe("taken a part at a time", () => {
    const PAGES = { ...FOLLOW, changes: true, holds: "", pages: [] };
    let time = 0;
    const clock = { now: () => time, after: () => () => {} };
    /** The list `shell` makes of `held`. */
    const after = (held: string[], shell: Frame): string[] => {
      const changed = shell.changed as { at: number[]; gone: string[]; of: number } | undefined;
      if (!changed) return ids(shell);
      const sent = ids(shell);
      const stay = held.filter((id) => !changed.gone.includes(id) && !sent.includes(id));
      const places = new Map(changed.at.map((place, n) => [place, sent[n]!]));
      const list = Array.from(
        { length: changed.of },
        (_, n) => places.get(n) ?? stay.shift() ?? "",
      );
      expect(stay).toEqual([]);
      return list;
    };

    it("#8767: the first part has the newest chats and says more are to come; each next one comes when asked", async () => {
      const record = testRecord();
      const made = chats(record, 300);
      const { port } = await serve(record, { clock });
      expect((await owner(port, null)).texts.join("")).toContain('"shellPages":true');
      const peer = await owner(port);
      peer.send(PAGES);
      const [first, ...others] = await shells(peer);
      expect(others).toEqual([]);
      expect(first!.more).toBe(true);
      const newest = made.toReversed();
      let list = ids(first!);
      expect(list.length).toBeGreaterThan(20);
      expect(list).toEqual(newest.slice(0, list.length));
      expect(JSON.stringify(first).length).toBeLessThan(PART_CHARS);
      let last = first!;
      while (last.more) {
        time += 1000;
        peer.send({ t: "more" });
        const answers = await shells(peer);
        expect(answers).toHaveLength(1);
        last = answers[0]!;
        expect(JSON.stringify(last).length).toBeLessThan(PART_CHARS);
        list = after(list, last);
        expect(list).toEqual(newest.slice(0, list.length));
      }
      expect(list).toEqual(newest);
      expect(last.more).toBe(false);
      // It has all of it: asking again brings nothing.
      peer.send({ t: "more" });
      expect(await shells(peer)).toEqual([]);
      run(record, "task.rename", { taskId: made[3], title: "Trip" });
      const [next] = await shells(peer);
      expect(ids(next!)).toEqual([made[3]]);
      expect(next).not.toHaveProperty("more");
    });

    it("#8767: each part is twice the one before while the app asks on quickly, and small again once it doesn't", async () => {
      const record = testRecord();
      chats(record, 900);
      const { port } = await serve(record, { clock });
      const peer = await owner(port);
      peer.send(PAGES);
      const parts = [ids((await shells(peer))[0]!).length];
      for (const later of [100, 100, 1000]) {
        time += later;
        peer.send({ t: "more" });
        parts.push(ids((await shells(peer))[0]!).length);
      }
      const first = parts[0]!;
      const times = parts.map((part) => Math.round((part / first) * 4) / 4);
      expect(times).toEqual([1, 2, 4, 1]);
    });

    it("#8767: the first part has the chats that bots, teams and apps open at and those at work or waiting, however old", async () => {
      const s = await appSetUp();
      const record = s.record();
      const [old, waits] = chats(record, 2, "pip") as [string, string];
      s.make();
      const teamId = s.ok("botTeam.create", {
        ...{ name: "Homes", goal: null, leadBotId: "pip" },
        members: ["pip", "june"].map((botId) => ({ botId, role: "" })),
      });
      const team = s.ok("botTeam.chat", { teamId });
      const mains = ["pip", "june"].map((id) => record.view((state) => state.mainTask(id)!.id));
      chats(record, 300, "pip");
      run(record, "message.send", { taskId: waits, text: "Hi" }, 900);
      const { port } = await serve(record);
      const peer = await owner(port);
      peer.send({ ...PAGES, apps: true, botTeams: true });
      const [first] = await shells(peer);
      const sent = ids(first!);
      expect(first!.more).toBe(true);
      expect(sent).toEqual(expect.arrayContaining([...mains, waits, team, s.taskId]));
      expect(sent).not.toContain(old);
      // In the engine's order.
      const all = record.shell(1000).tasks.map(({ id }) => id);
      expect(sent).toEqual(all.filter((id) => sent.includes(id)));
    });

    it("#8767: the first part has the chats the app has open, however old", async () => {
      const record = testRecord();
      const made = chats(record, 300);
      const { port } = await serve(record);
      const peer = await owner(port);
      peer.send({ ...PAGES, pages: [made[3], "deleted"] });
      const [first] = await shells(peer);
      expect(ids(first!)).toEqual([...made.toReversed().slice(0, ids(first!).length - 1), made[3]]);
      expect(first!.more).toBe(true);
    });

    it("#8767: news in a chat still to come brings that chat at once, and says nothing about the rest", async () => {
      const record = testRecord();
      const made = chats(record, 300);
      const { port } = await serve(record);
      const peer = await owner(port);
      peer.send(PAGES);
      const [first] = await shells(peer);
      const list = ids(first!);
      expect(list).not.toContain(made[0]);
      const [sent] = run(record, "message.send", { taskId: made[0], text: "Hi" }, 900).events;
      const { startsTurn: turnId } = sent!.payload;
      run(record, "turn.begin", { turnId, canSteer: false }, 900);
      run(record, "turn.end", { turnId, status: "finished" }, 900);
      const [news] = await shells(peer);
      expect(news).not.toHaveProperty("more");
      expect(after(list, news!)).toEqual([...list, made[0]]);
      // A chat it was never sent is archived: there is nothing to tell.
      run(record, "task.archive", { taskId: made[1] });
      const [none] = await shells(peer);
      expect(ids(none!)).toEqual([]);
      expect(none!.changed).toMatchObject({ gone: [], of: list.length + 1 });
    });

    it("#8767: after a break in the middle it goes on from what the app holds", async () => {
      const record = testRecord();
      const made = chats(record, 300);
      const { port } = await serve(record);
      const peer = await owner(port);
      peer.send(PAGES);
      const [first] = await shells(peer);
      const held = ids(first!);
      run(record, "task.rename", { taskId: made[299], title: "Trip" });
      const back = await owner(port);
      back.send({ ...PAGES, holds: first!.marks });
      const [sent] = await shells(back);
      expect(sent!.changed).toMatchObject({ nth: 1, lost: [0] });
      expect(sent!.more).toBe(true);
      const list = after(held.slice(1), sent!);
      expect(list.length).toBeGreaterThan(held.length);
      expect(list).toEqual(made.toReversed().slice(0, list.length));
      expect(ids(sent!)).not.toEqual(expect.arrayContaining([held[1]]));
      expect((sent!.marks as string).length).toBe(8 * ids(sent!).length);
    });

    it("#8767: only an app that asks for parts gets them", async () => {
      const record = testRecord();
      chats(record, 300);
      const { port } = await serve(record);
      const peer = await owner(port);
      peer.send({ ...FOLLOW, changes: true, holds: "" });
      const [whole] = await shells(peer);
      expect(ids(whole!)).toHaveLength(300);
      expect(whole).not.toHaveProperty("more");
      peer.send({ t: "more" });
      expect(await shells(peer)).toEqual([]);
      const decoded = (frame: Frame) => decodeClientFrame(JSON.stringify(frame));
      expect(decoded(PAGES)).toEqual(PAGES);
      expect(decoded({ t: "more" })).toEqual({ t: "more" });
      expect(decoded({ ...PAGES, pages: ["a"] })).toEqual({ ...PAGES, pages: ["a"] });
      for (const pages of [true, "a", [2]]) expect(() => decoded({ ...PAGES, pages })).toThrow();
      expect(() => decoded({ ...FOLLOW, pages: [] })).toThrow();
    });
  });

  it("#5332: is offered in the welcome and asked for with `true` or not at all", async () => {
    const { port } = await serve(testRecord());
    expect((await owner(port, null)).texts.join("")).toContain('"shellChanges":true');
    const decoded = (frame: Frame) => decodeClientFrame(JSON.stringify(frame));
    expect(decoded({ ...FOLLOW, changes: true })).toEqual({ ...FOLLOW, changes: true });
    expect(decoded({ ...FOLLOW, changes: true, botTeams: true })).toEqual({
      ...{ ...FOLLOW, changes: true, botTeams: true },
    });
    expect(() => decoded({ ...FOLLOW, changes: false })).toThrow();
  });

  it("#5332: comes after a whole one, with the tasks made, changed or moved and the ids of those gone", async () => {
    const record = testRecord();
    const [a, b, c] = chats(record, 3) as [string, string, string];
    const { port } = await serve(record);
    const [peer, older] = [await owner(port), await owner(port)];
    peer.send({ ...FOLLOW, changes: true });
    older.send(FOLLOW);
    const [first] = await shells(peer);
    expect(ids(first!)).toEqual([c, b, a]);
    expect(first).not.toHaveProperty("changed");
    await shells(older);
    /** The one shell each is sent after `change`. */
    const next = async (change: () => void) => {
      change();
      const [shell, ...rest] = await shells(peer);
      expect(rest).toEqual([]);
      const { sequence, tasks } = record.shell(1000);
      const [whole] = await shells(older);
      expect(whole).toMatchObject({ sequence, tasks });
      expect(whole).not.toHaveProperty("changed");
      expect(shell).toMatchObject({ sequence, bots: whole!.bots });
      expect(shell!.tasks).toEqual(
        (shell!.changed as { at: number[] }).at.map((place) => tasks[place]),
      );
      return [ids(shell!), shell!.changed];
    };

    expect(await next(() => run(record, "task.rename", { taskId: b, title: "Trip" }))).toEqual([
      [b],
      { nth: 1, at: [1], gone: [], of: 3 },
    ]);
    // It goes to the top. The others keep their order, so they aren't named.
    expect(await next(() => run(record, "task.pin", { taskId: a, pinned: true }))).toEqual([
      [a],
      { nth: 2, at: [0], gone: [], of: 3 },
    ]);
    expect(await next(() => run(record, "task.archive", { taskId: c }))).toEqual([
      [],
      { nth: 3, at: [], gone: [c], of: 2 },
    ]);
    let made = "";
    expect(
      await next(() => (made = taskIdOf(run(record, "task.create", { botId: "bot-1" }, 5000)))),
    ).toEqual([[made], { nth: 4, at: [1], gone: [], of: 3 }]);
  });

  it("#5332: names the chats in which a run ended or a request opened since the one before, listed ones alone", async () => {
    const record = testRecord();
    const [a, b, c] = chats(record, 3) as [string, string, string];
    const peer = await owner((await serve(record)).port);
    const begin = (taskId: string) => {
      const [sent] = run(record, "message.send", { taskId, text: "Go" }).events;
      const turnId = sent!.payload.startsTurn as string;
      run(record, "turn.begin", { turnId, canSteer: false });
      return turnId;
    };
    const end = (turnId: string, status = "finished") =>
      run(record, "turn.end", { turnId, status, ...(status === "failed" && { error: "No." }) });
    const ask = (turnId: string, requestId: string) =>
      run(record, "turn.request", {
        turnId,
        requestId,
        kind: "question",
        prompt: "Which?",
        options: [{ id: "yes", label: "Yes" }],
        status: "open",
      });
    // Before the first list there is none to be news since.
    end(begin(a));
    peer.send({ ...FOLLOW, changes: true });
    expect((await shells(peer)).map(({ changed }) => changed)).toEqual([undefined]);
    /** The news of the one shell sent after `change`, all of which fits before it. */
    const news = async (change: () => void) => {
      change();
      const [shell, ...rest] = await shells(peer);
      expect(rest).toEqual([]);
      return (shell!.changed as { news?: string[] }).news;
    };
    let made = "";
    let asking = "";
    expect(
      await news(() => {
        end(begin(a));
        end(begin(b), "failed");
        made = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
        end(begin(made));
        end(begin(c));
        run(record, "task.archive", { taskId: c });
      }),
    ).toEqual([a, b, made]);
    expect(await news(() => (asking = begin(b)))).toBeUndefined();
    expect(await news(() => ask(asking, "q1"))).toEqual([b]);
    expect(await news(() => run(record, "task.rename", { taskId: a, title: "Trip" }))).toBe(
      undefined,
    );
    // One that ended in the archive isn't listed, and comes back without news.
    expect(await news(() => run(record, "task.restore", { taskId: c }))).toBeUndefined();
  });

  it("#5332: with 500 chats a message sends under a fiftieth of the whole list", async () => {
    const record = testRecord();
    const [taskId] = chats(record, 500);
    const peer = await owner((await serve(record)).port);
    peer.send({ ...FOLLOW, changes: true });
    await shells(peer);
    const size = () => peer.texts.findLast((text) => text.startsWith('{"t":"shell"'))!.length;
    const whole = size();
    run(record, "message.send", { taskId, text: "Hi" }, 9000);
    await shells(peer);
    expect(size() * 50).toBeLessThan(whole);
  });

  it("#5332: starts whole again after another follow, and with agent kinds named anew it says which tasks went", async () => {
    const record = testRecord();
    const [a] = chats(record, 1);
    const peer = await owner((await serve(record)).port);
    peer.send({ ...FOLLOW, changes: true });
    await shells(peer);
    peer.send({ ...FOLLOW, changes: true });
    const [again] = await shells(peer);
    expect(ids(again!)).toEqual([a]);
    expect(again).not.toHaveProperty("changed");
    // Asked for without it, each is whole.
    peer.send(FOLLOW);
    await shells(peer);
    createTask(record);
    const [whole] = await shells(peer);
    expect(ids(whole!)).toHaveLength(2);
    expect(whole).not.toHaveProperty("changed");
    const kinds = { t: "call", id: "k", kind: "connection.understands", payload: { agents: [] } };
    peer.send({ ...FOLLOW, changes: true });
    await shells(peer);
    peer.send(kinds);
    const [none] = await shells(peer);
    expect(none).toMatchObject({ tasks: [], bots: [], changed: { nth: 1, at: [], of: 0 } });
    expect((none!.changed as { gone: string[] }).gone).toHaveLength(2);
  });
});
