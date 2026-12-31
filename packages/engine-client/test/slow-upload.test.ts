// A person's file over a weak connection, against a real engine in this process: each frame the
// client sends takes its time on the way there, by a clock the test moves.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AttachmentStore } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { fileStopped, readWhole } from "../src/commands/files.ts";
import { SENDS_ITSELF_MS } from "../src/client.ts";
import { createEngineSession, ENGINE_ATTACHMENTS, RETRY_MAX_MS } from "../src/index.ts";
import { bot, engine, peer, until } from "./engine.ts";

const PHOTO = randomBytes(3 * 1024 * 1024);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * `PHOTO` sent on a line of `kbit` kbit/s with `delay` ms for each answer; after `stops` pieces it
 * stands still. `cuts`: the line ends as the message itself goes, and is a fast one from then on.
 */
async function sendPhoto(kbit: number, { delay = 0, stops = Infinity, cuts = false } = {}) {
  const { address } = await engine([[{ type: "say", pieces: ["Got it."] }]]);
  let ms = 0;
  vi.spyOn(performance, "now").mockImplementation(() => ms);
  onTestFinished(() => void vi.restoreAllMocks());
  const queue: { frame: Record<string, unknown>; at: number }[] = [];
  let slow = false;
  const me = await peer(address, {
    liveness: true,
    withhold: (frame) => slow && queue.push({ frame, at: ms }) > 0,
  });
  const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId: await bot(me), label: null });
  await session.apply({ type: "openSession", key });
  const { id } = store.add({ fileName: "leak.jpg", mimeType: "image/jpeg" }, PHOTO.length, () =>
    PHOTO.toString("base64"),
  );

  slow = true;
  const ended = session
    .apply({ type: "sendMessage", key, text: "The leak", mode: "auto", attachmentIds: [id] })
    .then(
      () => null,
      (error: unknown) => (error as Error).message,
    )
    .finally(() => (slow = false));
  let pieces = 0;
  let longestWait = 0;
  while (slow) {
    const next = queue[0];
    if (next === undefined) {
      await turn();
      continue;
    }
    longestWait = Math.max(longestWait, ms - next.at);
    if (next.frame.kind === "file.put.piece") pieces += 1;
    if (cuts && next.frame.kind === "message.send") {
      slow = false;
      me.sockets[0]!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      me.clock.advance(RETRY_MAX_MS);
      break;
    }
    const data = JSON.stringify(next.frame);
    let left = pieces > stops ? Infinity : data.length / (kbit / 8) + delay;
    while (slow && left > 0) {
      const step = Math.min(left, 1000);
      ms += step;
      me.clock.advance(step);
      left -= step;
      await turn();
    }
    queue.shift();
    if (slow) Reflect.apply(WebSocket.prototype.send, me.sockets.at(-1)!.socket, [data]);
  }
  return { error: await ended, seconds: ms / 1000, pieces, longestWait, me, key };
}

describe("a file on a weak connection", () => {
  for (const kbit of [60, 208])
    it(`#8486: a photo of 3 MB arrives whole at ${kbit} kbit/s, and nothing waits long behind a piece of it`, async () => {
      const { error, longestWait, me, key } = await sendPhoto(kbit);
      expect(error).toBeNull();
      const file = await until(
        me.client,
        () => me.client.record(key)?.messages.flatMap(({ files }) => files)[0],
      );
      expect(sha((await readWhole(me.client, key, file.id, PHOTO.length))!)).toBe(sha(PHOTO));
      expect(longestWait).toBeLessThan(5_000);
      expect(me.sockets).toHaveLength(1);
    });

  it("#8487: a message whose photo took longer than ten minutes still goes by itself after a lost connection", async () => {
    const { error, seconds, me, key } = await sendPhoto(30, { cuts: true });
    expect(seconds * 1000).toBeGreaterThan(SENDS_ITSELF_MS);
    expect(error).toBeNull();
    await until(me.client, () => me.client.record(key)?.messages.some(({ files }) => files.length));
  });

  it("#8486: one that stands still ends after 45 seconds, as any silence", async () => {
    const { error, seconds } = await sendPhoto(208, { stops: 2 });
    expect(error).toBe(fileStopped("leak.jpg"));
    expect(seconds).toBeLessThan(60);
  });

  it("#8486: on a fast connection with a long way there and back, a few large pieces carry it", async () => {
    const { error, pieces } = await sendPhoto(50_000, { delay: 100 });
    expect(error).toBeNull();
    expect(pieces).toBeLessThanOrEqual(6);
  });
});
