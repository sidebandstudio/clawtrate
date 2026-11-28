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

  it("a read that fails leaves the task as listed, isn't asked again on that connection, and is on the next", async () => {
    const gateway = noted();
    gateway.failTails = true;
    const { client } = await phoneClient(gateway);
    await until(() => client.state.quietTails?.[PIP_KEY] !== undefined);
    expect(client.state.quietTails?.[PIP_KEY]?.end).toBeNull();
    gateway.relist();
    await sleep(400);
    expect(gateway.tailReads()).toBe(1);
    gateway.failTails = false;
    gateway.fake.dropAll();
    await until(() => client.state.quietTails?.[PIP_KEY]?.end != null);
    expect(gateway.tailReads()).toBe(2);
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
      updatedAt: T + 40_005,
      preview: NOTE_LISTED,
      end: null,
    });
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
    const tail = { updatedAt: T + 40_005, preview: NOTE_LISTED, end };
    expect(seenThroughQuietTail(task, T + 2_005, tail)).toBe(T + 40_005);
    // A newer row with the same words, and a change of its words.
    const newer = { ...task, updatedAt: T + 60_005 };
    expect(seenThroughQuietTail(newer, T + 2_005, tail)).toBe(T + 2_005);
    expect(seenThroughQuietTail({ ...task, preview: "Rain" }, T + 2_005, tail)).toBe(T + 2_005);
    // Read before the row ahead of the quiet lines, or never: still to read.
    expect(seenThroughQuietTail(task, T + 1_000, tail)).toBe(T + 1_000);
    expect(seenThroughQuietTail(task, undefined, tail)).toBeUndefined();
  });
});
