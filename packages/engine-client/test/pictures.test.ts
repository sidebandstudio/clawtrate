// A bot's picture file on the engine, drawn as its `avatarUrl`: read once each time it changes, and
// the one Edit picture opens on and is held to. One client changes the pictures; the other watches.
import { pictureDigest, PICTURE_REFUSED, PictureSaveRefused } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** A PNG file as the engine takes one: its first bytes say what it is. */
const png = (rest: string) =>
  `data:image/png;base64,${Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(rest),
  ]).toString("base64")}`;

async function twoClients() {
  const { address } = await engine([]);
  const other = await peer(address);
  const botId = await bot(other);
  const me = await peer(address);
  await connected(me.client);
  const set = (avatar: string, read?: string | null) =>
    other.apply({
      type: "setBotPicture",
      botId,
      avatar,
      expected: read ?? null,
      stamp: stamp(other.client),
      ...(read === undefined ? {} : { read }),
    });
  const shown = (url: string | null) =>
    until(me.client, (state) => {
      const found = state.bots.find((each) => each.id === botId);
      return found?.avatarUrl === url && found;
    });
  return { me, other, botId, set, shown };
}

const pictureReads = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "read" && frame.kind === "bot.picture");

describe("a bot's picture on the engine", () => {
  it("#8327: a save delayed after checking the picture cannot replace another device's new picture", async () => {
    const { me, botId, set, shown } = await twoClients();
    await set(png("first"));
    const read = pictureDigest((await shown(png("first"))).avatarUrl);
    const command = me.client.command;
    me.client.command = async (...args) => {
      expect(args[0]).toBe("bot.picture");
      await set(png("theirs"), read);
      await shown(png("theirs"));
      return command(...args);
    };
    const late = me.apply({
      type: "setBotPicture",
      botId,
      avatar: png("late"),
      expected: read,
      read,
      stamp: stamp(me.client),
    });
    await expect(late).rejects.toBeInstanceOf(PictureSaveRefused);
    await expect(late).rejects.toThrow(PICTURE_REFUSED["picture-changed"]);
    expect(await me.apply({ type: "readBotPicture", botId, stamp: stamp(me.client) })).toEqual({
      read: pictureDigest(png("theirs")),
    });
  });

  it("is drawn from its file, read once a change; a new one replaces it, and a cleared one goes", async () => {
    const { me, other, botId, set, shown } = await twoClients();
    await shown(null);
    await set(png("first"));
    await shown(png("first"));
    expect(pictureReads(me)).toHaveLength(1);
    await set(png("second"));
    const drawn = await shown(png("second"));
    expect(pictureReads(me)).toHaveLength(2);
    // A change to the bot that isn't its picture reads nothing again, and keeps the picture.
    await other.client.command("bot.rename", { botId, name: "Iris" });
    const renamed = await until(me.client, (state) =>
      state.bots.find((each) => each.id === botId && each.name === "Iris"),
    );
    expect(renamed.avatarUrl).toBe(drawn.avatarUrl);
    expect(pictureReads(me)).toHaveLength(2);
    await other.client.command("bot.picture", { botId, picture: null });
    await shown(null);
  });

  it("is what Edit picture opens on and is held to: saved over it, refused once another changed it", async () => {
    const { me, botId, set, shown } = await twoClients();
    await set(png("first"));
    const drawn = await shown(png("first"));
    const at = stamp(me.client);
    const { read } = await me.apply({ type: "readBotPicture", botId, stamp: at });
    expect(read).toBe(pictureDigest(drawn.avatarUrl));
    const save = { type: "setBotPicture", botId, expected: read, stamp: at, read } as const;
    expect(await me.apply({ ...save, avatar: png("mine") })).toEqual({ confirmed: true });
    await shown(png("mine"));
    // Another client changes it while Edit picture is open on the one saved.
    const opened = await me.apply({ type: "readBotPicture", botId, stamp: at });
    await set(png("theirs"));
    const stale = me.apply({
      ...save,
      avatar: png("late"),
      read: opened.read,
      expected: opened.read,
    });
    await expect(stale).rejects.toBeInstanceOf(PictureSaveRefused);
    await expect(stale).rejects.toThrow(PICTURE_REFUSED["picture-changed"]);
    await shown(png("theirs"));
  });
});
