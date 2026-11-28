// F-560 F-590: the reads of a task's last rows for a viewer that keeps its own memory of what it
// read (`quiet-tails.ts`): when, how often, on which connections, and what a failure leaves.

import { describe, expect, it } from "vitest";
import {
  MAX_QUIET_TAIL_READS,
  QUIET_TAIL_CHARS,
  QUIET_TAIL_ROWS,
  seenThroughQuietTail,
} from "../src/index.ts";
import { sleep, tokenKey, until } from "./fake-gateway.ts";
import {
  NOTE_LISTED,
  NOTE_TEXT,
  note,
  phoneClient,
  phoneStorage,
  PIP_KEY,
  QuietGateway,
  reply,
  T,
  URL_A,
  URL_B,
} from "./quiet-gateway.ts";

/** A gateway whose task ends with a reply and then the gateway's marked note. */
function noted(identity = "gw-a") {
  const gateway = new QuietGateway(identity);
  gateway.task(PIP_KEY);
  gateway.write(PIP_KEY, reply("The trail is open.", T + 2_000));
  gateway.write(PIP_KEY, note(T + 40_000));
  return gateway;
}

describe("F-560 F-590: reading a task's last rows when its preview may be a quiet line", () => {
  it("reads them once for the row, read scope only, and keeps what their end says of that row", async () => {
    const gateway = noted();
    const { client } = await phoneClient(gateway);
    await until(() => client.state.quietTails?.[PIP_KEY] !== undefined);
    expect(client.state.quietTails?.[PIP_KEY]).toEqual({
      gatewayId: "gw-a",
      updatedAt: T + 40_005,
      preview: NOTE_LISTED,
      end: { readFrom: T + 2_000, shown: "The trail is open." },
    });
    expect(gateway.fake.calls("chat.history")).toEqual([
      { sessionKey: PIP_KEY, limit: QUIET_TAIL_ROWS, maxChars: QUIET_TAIL_CHARS },
    ]);
    // The same row isn't read again; a row moved since is.
    gateway.relist();
    await sleep(400);
    expect(gateway.tailReads()).toBe(1);
    gateway.write(PIP_KEY, note(T + 50_000));
    gateway.relist();
    await until(() => gateway.tailReads() === 2);
    client.stop();
  });

  it("reads nothing on a connection that writes, where unread is the gateway's", async () => {
    const gateway = noted();
    const scopes = ["operator.read", "operator.write"];
    const { client } = await phoneClient(gateway, {
      client: { readOnly: false },
      storage: phoneStorage({
        [tokenKey(URL_A)]: JSON.stringify({
          token: "device-token",
          grantedScopes: scopes,
          heldScopes: scopes,
        }),
      }),
    });
    await until(() => client.state.connection.canWrite);
    await sleep(400);
    expect(gateway.tailReads()).toBe(0);
    expect(client.state.quietTails ?? {}).toEqual({});
    client.stop();
  });

  it("reads none for a task whose preview isn't a quiet line's; an open history holds the row it was asked for under", async () => {
    const gateway = new QuietGateway("gw-a");
    gateway.task(PIP_KEY);
    gateway.write(PIP_KEY, reply("The trail is open.", T + 2_000));
    const { client } = await phoneClient(gateway);
    client.openSession(PIP_KEY);
    await until(() => client.state.transcripts[PIP_KEY]?.status === "ready");
    expect(client.state.transcripts[PIP_KEY]!.listedAs).toEqual({
      updatedAt: T + 2_005,
      preview: "The trail is open.",
    });
    await sleep(300);
    expect(gateway.tailReads()).toBe(0);
    // The note comes live, and the list moves to it later: the history read for the note was asked
    // for under the reply's row, so it doesn't hold the new row, and the task's last rows are read.
    gateway.write(PIP_KEY, note(T + 40_000));
    gateway.fake.emit("session.message", { sessionKey: PIP_KEY, message: note(T + 40_000) });
    await sleep(300);
    gateway.relist();
    await until(() => gateway.tailReads() === 1);
    client.stop();
  });

  it("a read that fails leaves the task as listed, and isn't asked again, on the next connection either, until its row changes", async () => {
    const gateway = noted();
    gateway.failTails = true;
    const { client } = await phoneClient(gateway);
    await until(() => client.state.quietTails?.[PIP_KEY] !== undefined);
    expect(client.state.quietTails?.[PIP_KEY]?.end).toBeNull();
    gateway.failTails = false;
    gateway.relist();
    const { connectedAt } = client.state.connection;
    gateway.fake.dropAll();
    await until(
      () =>
        client.state.connection.connectedAt !== connectedAt &&
        client.state.discovery.status === "ready" &&
        client.state.connection.gatewayId !== null,
    );
    await sleep(400);
    expect(gateway.tailReads()).toBe(1);
    gateway.write(PIP_KEY, note(T + 50_000));
    gateway.relist();
    await until(() => client.state.quietTails?.[PIP_KEY]?.end != null);
    expect(gateway.tailReads()).toBe(2);
    client.stop();
  });

  it("reads only a task the host has read there, and none for a host that asks for none", async () => {
    const gateway = noted();
    gateway.task("agent:pip:other");
    gateway.write("agent:pip:other", note(T + 45_000));
    const asked: string[] = [];
    const some = await phoneClient(gateway, {
      client: {
        readQuietTail: (gatewayId, key) => {
          asked.push(`${gatewayId} ${key}`);
          return key === PIP_KEY;
        },
      },
    });
    await until(() => some.client.state.quietTails?.[PIP_KEY] !== undefined);
    await sleep(300);
    expect(
      gateway.fake.calls("chat.history").map((each) => (each as { sessionKey: string }).sessionKey),
    ).toEqual([PIP_KEY]);
    expect(asked).toContain("gw-a agent:pip:other");
    some.client.stop();
    const none = noted();
    const { client } = await phoneClient(none, { readsTails: false });
    await sleep(400);
    expect(none.tailReads()).toBe(0);
    expect(client.state.quietTails).toBeUndefined();
    client.stop();
  });

  it("a task that goes, or whose row moves, while its read is on the way leaves nothing of that read", async () => {
    const gateway = noted();
    let answer = () => {};
    gateway.holdTails = new Promise((resolve) => (answer = resolve));
    const { client } = await phoneClient(gateway);
    await until(() => gateway.tailReads() === 1);
    gateway.rows.delete(PIP_KEY);
    gateway.relist();
    const gone = () => Object.values(client.state.tasksByBot).flat().length === 0;
    await until(gone);
    // Not for a moment: a viewer's snapshot could hold it.
    let kept = false;
    client.store.subscribe(() => (kept ||= gone() && PIP_KEY in (client.state.quietTails ?? {})));
    answer();
    await sleep(300);
    expect(kept).toBe(false);
    expect(client.state.quietTails ?? {}).toEqual({});
    // Back with a newer row: read for that row.
    gateway.holdTails = null;
    gateway.rows.set(PIP_KEY, {
      key: PIP_KEY,
      sessionId: `s-${PIP_KEY}`,
      updatedAt: T,
      unread: true,
    });
    gateway.write(PIP_KEY, note(T + 60_000));
    gateway.relist();
    await until(() => client.state.quietTails?.[PIP_KEY]?.updatedAt === T + 60_005);
    // Gone again, and what was read of it with it.
    gateway.rows.delete(PIP_KEY);
    gateway.relist();
    await until(gone);
    expect(client.state.quietTails).toEqual({});
    client.stop();
  });

  it(`reads at most ${MAX_QUIET_TAIL_READS} tasks on one connection, the newest first`, async () => {
    const gateway = new QuietGateway("gw-a");
    for (let index = 0; index < MAX_QUIET_TAIL_READS + 4; index += 1) {
      const key = `agent:pip:t${index}`;
      gateway.task(key);
      gateway.write(key, reply("The trail is open.", T + index * 1_000));
      gateway.write(key, note(T + index * 1_000 + 500));
    }
    const { client } = await phoneClient(gateway);
    await until(() => Object.keys(client.state.quietTails ?? {}).length === MAX_QUIET_TAIL_READS);
    await sleep(300);
    expect(gateway.fake.calls("chat.history")).toHaveLength(MAX_QUIET_TAIL_READS);
    // The oldest four are left as listed.
    for (let index = 0; index < 4; index += 1)
      expect(client.state.quietTails?.[`agent:pip:t${index}`]).toBeUndefined();
    client.stop();
  });

  it("another gateway's reads go with it, even for a task it lists the same", async () => {
    const a = noted("gw-a");
    // B lists the task with the same time and preview, but its last row is a bot's message in the
    // note's words.
    const b = new QuietGateway("gw-b");
    b.task(PIP_KEY);
    b.write(PIP_KEY, reply(NOTE_TEXT, T + 40_000));
    const { client } = await phoneClient(a, { b });
    await until(() => client.state.quietTails?.[PIP_KEY]?.end != null);
    await client.connect({ url: URL_B });
    await until(() => client.state.connection.gatewayId === "gw-b" && b.tailReads() === 1);
    await until(() => client.state.quietTails?.[PIP_KEY] !== undefined);
    expect(client.state.quietTails?.[PIP_KEY]).toEqual({
      gatewayId: "gw-b",
      updatedAt: T + 40_005,
      preview: NOTE_LISTED,
      end: null,
    });
    client.stop();
  });

  it("another gateway at the same address is read for itself; the same one, reconnected, isn't read again", async () => {
    const gateway = noted("gw-a");
    const { client } = await phoneClient(gateway);
    await until(() => client.state.quietTails?.[PIP_KEY]?.end != null);
    const { connectedAt } = client.state.connection;
    gateway.fake.dropAll();
    await until(
      () =>
        client.state.connection.connectedAt !== connectedAt &&
        client.state.discovery.status === "ready" &&
        client.state.connection.gatewayId !== null,
    );
    await sleep(400);
    expect(gateway.tailReads()).toBe(1);
    expect(client.state.quietTails?.[PIP_KEY]?.end).not.toBeNull();
    // Another gateway answers there: the same row, whose last message is a bot's in the note's words.
    gateway.fake.handlers["gateway.identity.get"] = () => ({ deviceId: "gw-b" });
    gateway.histories.set(PIP_KEY, [reply(NOTE_TEXT, T + 40_000)]);
    gateway.fake.dropAll();
    await until(() => client.state.quietTails?.[PIP_KEY]?.gatewayId === "gw-b");
    expect(client.state.quietTails?.[PIP_KEY]?.end).toBeNull();
    expect(gateway.tailReads()).toBe(2);
    client.stop();
  });

  it("reads nothing until the gateway is named, and then it does", async () => {
    const gateway = noted("gw-a");
    let named = false;
    gateway.fake.handlers["gateway.identity.get"] = () => {
      if (!named) throw new Error("not yet");
      return { deviceId: "gw-a" };
    };
    const { client } = await phoneClient(gateway, { named: false });
    await sleep(400);
    expect(client.state.connection.gatewayId).toBeNull();
    expect(gateway.tailReads()).toBe(0);
    named = true;
    await until(() => client.state.quietTails?.[PIP_KEY]?.end != null);
    client.stop();
  });

  it("what a read found counts only for the row it was read for", () => {
    const task = {
      key: PIP_KEY,
      botId: "pip",
      sessionId: null,
      title: "Trail",
      preview: NOTE_LISTED,
      updatedAt: T + 40_005,
      status: "done" as const,
      unread: true,
    };
    const end = { readFrom: T + 2_000, shown: "The trail is open." };
    const tail = { gatewayId: "gw-a", updatedAt: T + 40_005, preview: NOTE_LISTED, end };
    expect(seenThroughQuietTail(task, T + 2_005, tail, "gw-a")).toBe(T + 40_005);
    // Another gateway's row, or one whose gateway isn't named yet, with the same time and words.
    expect(seenThroughQuietTail(task, T + 2_005, tail, "gw-b")).toBe(T + 2_005);
    expect(seenThroughQuietTail(task, T + 2_005, tail, null)).toBe(T + 2_005);
    // A newer row with the same words, and a change of its words.
    const newer = { ...task, updatedAt: T + 60_005 };
    expect(seenThroughQuietTail(newer, T + 2_005, tail, "gw-a")).toBe(T + 2_005);
    expect(seenThroughQuietTail({ ...task, preview: "Rain" }, T + 2_005, tail, "gw-a")).toBe(
      T + 2_005,
    );
    // Read before the row ahead of the quiet lines, or never: still to read.
    expect(seenThroughQuietTail(task, T + 1_000, tail, "gw-a")).toBe(T + 1_000);
    expect(seenThroughQuietTail(task, undefined, tail, "gw-a")).toBeUndefined();
  });
});
