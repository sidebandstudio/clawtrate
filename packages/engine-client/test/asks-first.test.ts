// "Ask before changes" on the engine: a bot's `permissions` folded from the record, and a press
// that writes the one value pressed, against a real engine in this process.
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const permissionsOf = (me: Peer, botId: string) =>
  me.client.state.bots.find((each) => each.id === botId)?.permissions;

/** What `me` sent of `bot.update`, in order. */
const updates = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "bot.update")
    .map((frame) => frame.payload as Record<string, unknown>);

const press = (me: Peer, botId: string, permissions: "full" | "ask") =>
  me.apply({ type: "setBotPermissions", botId, permissions, stamp: stamp(me.client) });

describe("asking before changes on the engine", () => {
  it("F-140 a live frame belongs to the open task on this connection, never the shared state", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done"] }]], {
      computerHost: {
        async perform() {
          return { status: "ready" };
        },
        close() {},
        async preview() {
          return { status: "frame", jpeg: "private-frame" };
        },
      },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const at = { ...stamp(me.client), hello: me.client.state.connection.hello };
    const command = { type: "viewMac", key, full: true, stamp: at } as const;
    expect(await me.apply(command)).toMatchObject({ jpeg: "private-frame", control: false });
    expect(await me.apply({ type: "controlMac", take: true, stamp: at })).toBe(true);
    expect(await me.apply(command)).toMatchObject({ control: true });
    expect(JSON.stringify(me.client.state)).not.toContain("private-frame");
    await expect(me.apply({ ...command, stamp: { ...at, hello: at.hello + 1 } })).rejects.toThrow();
    await expect(me.apply({ ...command, key: "other" })).rejects.toThrow();
  });
  it("F-721 the bot page shows the Mac's saved switch on every connection", async () => {
    const { address } = await engine([], {
      computerHost: {
        async perform() {
          return { status: "ready" };
        },
        close() {},
      },
    });
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    for (const on of [true, false]) {
      await me.apply({ type: "setBotComputer", botId, on, stamp: stamp(me.client) });
      await until(
        other.client,
        (state) => state.bots.find((b) => b.id === botId)?.canUseMac === on,
      );
    }
  });
  it("is off for a new bot; on and off each write once, and every client reads the record", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    await until(other.client, () => permissionsOf(other, botId));
    expect(permissionsOf(me, botId)).toBe("full");
    expect(permissionsOf(other, botId)).toBe("full");

    await press(me, botId, "ask");
    expect(updates(me)).toEqual([{ botId, permissions: "ask" }]);
    await until(me.client, () => permissionsOf(me, botId) === "ask");
    await until(other.client, () => permissionsOf(other, botId) === "ask");

    // The same press again: nothing changed, so nothing is written.
    await press(me, botId, "ask");
    expect(updates(me)).toHaveLength(1);

    await press(me, botId, "full");
    expect(updates(me).slice(1)).toEqual([{ botId, permissions: "full" }]);
    await until(other.client, () => permissionsOf(other, botId) === "full");
  });

  it("gives the engine's sentence when it refuses, and the record keeps its value", async () => {
    const { address } = await engine([]);
    // The write reaches the engine for a bot it doesn't have.
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "bot.update") (frame.payload as { botId: string }).botId = "gone";
      },
    });
    const botId = await bot(me);
    await expect(press(me, botId, "ask")).rejects.toThrow("That bot does not exist.");
    expect(updates(me)).toHaveLength(1);
    expect(permissionsOf(me, botId)).toBe("full");
  });
});
