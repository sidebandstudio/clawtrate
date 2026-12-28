// "Ask before changes" on the engine: a bot's `permissions` folded from the record, and a press
// that writes the one value pressed, against a real engine in this process.
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import type { ComputerAction, ComputerResult } from "@clawtrate/engine";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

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
  it.skipIf(process.platform === "win32")(
    "#3348: a paired manager sees a standalone Mac and manages access without owner scope",
    async () => {
      const sent = vi.fn<(action: ComputerAction) => ComputerResult | undefined>();
      const closed = vi.fn();
      const { address } = await engine([[{ type: "say", pieces: ["Done"] }]], {
        computer: { host: "Studio Mac", os: "macOS", arch: "arm64" },
        // Keep the control socket under the Mac’s 104-byte limit.
        home: tempDir("paired-mac-", "/tmp"),
        control: { platform: "darwin" },
        computerHost: {
          controller: () => ({
            async perform(action) {
              if (action.action === "screenshot")
                return { status: "picture", width: 800, height: 500, png: "private" };
              return sent(action) ?? { status: "sent" };
            },
            close: closed,
          }),
          async perform() {
            return { status: "ready" };
          },
          async preview(full) {
            return { status: "frame", jpeg: full ? "full-frame" : "small-frame" };
          },
          close() {},
        },
      });
      const local = await peer(address);
      const botId = await bot(local);
      const { code } = (await local.client.call("device.code.create", {})) as { code: string };
      const paired = await peer(address, { pair: { code, name: "Office" } });
      await connected(paired.client);
      expect(paired.client.state.connection).toMatchObject({
        computer: "Studio Mac",
        macComputer: true,
        scopes: ["read", "operate", "manage"],
      });
      for (const on of [true, false]) {
        await paired.apply({ type: "setBotComputer", botId, on, stamp: stamp(paired.client) });
        await until(
          local.client,
          (state) => state.bots.find((b) => b.id === botId)?.canUseMac === on,
        );
      }
      const { key } = await paired.apply({ type: "createTask", botId, text: "Hi", label: null });
      const at = { ...stamp(paired.client), hello: paired.client.state.connection.hello };
      for (const full of [false, true]) {
        const frame = await paired.apply({ type: "viewMac", key, full, stamp: at });
        expect(frame).toMatchObject({ jpeg: full ? "full-frame" : "small-frame", control: false });
        expect(JSON.stringify(paired.client.state)).not.toContain("-frame");
      }
      await expect(paired.client.call("agent.sign-in", {})).rejects.toThrow("not allowed");
      await expect(
        paired.apply({ type: "viewMac", key, full: true, stamp: { ...at, hello: at.hello + 1 } }),
      ).rejects.toThrow();
      const remote = { key, view: "window" };
      const watch = { type: "viewMac", ...remote, full: true, stamp: at } as const;
      const take = { type: "controlMac", take: true, remote, stamp: at } as const;
      const press = {
        type: "inputMac",
        remote,
        stamp: at,
        frameId: "old",
        input: { action: "click", x: 0.75, y: 0.5 },
      } as const;
      await expect(paired.apply(press)).rejects.toThrow();
      await paired.apply(watch);
      expect(await paired.apply(take)).toBe(true);
      const frame = await paired.apply(watch);
      expect(frame).toMatchObject({ control: true, frameId: expect.any(String) });
      const click = { ...press, frameId: frame.frameId! };
      await expect(
        paired.apply({ ...click, stamp: { ...at, hello: at.hello + 1 } }),
      ).rejects.toThrow();
      expect(await paired.apply(click)).toBe(true);
      await expect(paired.apply(click)).rejects.toThrow();
      expect(sent).toHaveBeenCalledExactlyOnceWith({ action: "click", x: 600, y: 250 });
      expect(JSON.stringify(paired.client.state)).not.toContain(click.frameId);
      // Input that would land in Clawtrate is said so, and this view still has control.
      sent.mockReturnValueOnce({ status: "own-window" });
      const { frameId } = await paired.apply(watch);
      expect(await paired.apply({ ...press, frameId: frameId! })).toBe("own-window");
      expect(closed).not.toHaveBeenCalled();
      expect(await paired.apply(watch)).toMatchObject({
        control: true,
        frameId: expect.any(String),
      });
      expect(await paired.apply({ ...take, take: false })).toBe(false);
      expect(closed).toHaveBeenCalledTimes(1);
      await paired.apply(watch);
      expect(await paired.apply(take)).toBe(true);
      await paired.apply({ type: "closeSession", key });
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(2));
      await expect(paired.apply(click)).rejects.toThrow();
      await paired.apply({ type: "openSession", key });
      await paired.apply(watch);
      expect(await paired.apply(take)).toBe(true);
      paired.session.dispose();
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(3));
      expect(paired.client.state.connection.status).toBe("connected");
    },
  );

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
  it("is on for a new bot; off and on each write once, and every client reads the record", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    await until(other.client, () => permissionsOf(other, botId));
    expect(permissionsOf(me, botId)).toBe("ask");
    expect(permissionsOf(other, botId)).toBe("ask");

    await press(me, botId, "full");
    expect(updates(me)).toEqual([{ botId, permissions: "full" }]);
    await until(me.client, () => permissionsOf(me, botId) === "full");
    await until(other.client, () => permissionsOf(other, botId) === "full");

    // The same press again: nothing changed, so nothing is written.
    await press(me, botId, "full");
    expect(updates(me)).toHaveLength(1);

    await press(me, botId, "ask");
    expect(updates(me).slice(1)).toEqual([{ botId, permissions: "ask" }]);
    await until(other.client, () => permissionsOf(other, botId) === "ask");
  });

  it("#6490: a choice made for one bot never reaches another made under its id, also when it is replaced on the way", async () => {
    const { address } = await engine([]);
    let late = false;
    const me = await peer(address, {
      rewrite: (frame) => {
        const payload = frame.payload as { madeAt?: number };
        if (late && frame.kind === "bot.update") payload.madeAt! -= 1;
      },
    });
    const botId = await bot(me);
    const { createdAt } = me.client.state.bots.find((each) => each.id === botId)!;
    const choose = (at: number) =>
      me.apply({
        ...{ type: "setBotPermissions", botId, permissions: "full", createdAt: at },
        stamp: stamp(me.client),
      });
    await expect(choose(createdAt! - 1)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(updates(me)).toEqual([]);
    late = true;
    await expect(choose(createdAt!)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(permissionsOf(me, botId)).toBe("ask");
    late = false;
    await choose(createdAt!);
    expect(updates(me).at(-1)).toEqual({ botId, permissions: "full", madeAt: createdAt });
    await until(me.client, () => permissionsOf(me, botId) === "full");
  });

  it("#3747: New bot's choice reaches the engine: a bot made to work without asking is full", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const { botId } = await me.apply({
      type: "createBot",
      name: "Bo",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Helps with the garden.",
      permissions: "full",
      stamp: stamp(me.client),
    });
    await until(me.client, () => permissionsOf(me, botId) === "full");
    const created = me.sockets
      .flatMap((socket) => socket.sent)
      .find((frame) => frame.kind === "bot.create");
    expect(created?.payload).toMatchObject({ permissions: "full" });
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
    await expect(press(me, botId, "full")).rejects.toThrow("That bot does not exist.");
    expect(updates(me)).toHaveLength(1);
    expect(permissionsOf(me, botId)).toBe("ask");
  });
});
