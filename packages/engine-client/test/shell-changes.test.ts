import type { ScriptStep } from "@clawtrate/agents";
import type { ShellTask } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { listAfter } from "../src/fold/shell-changes.ts";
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
        if (frame.t === "follow") delete frame.changes;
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
});
