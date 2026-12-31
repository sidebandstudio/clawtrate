// The connection: catching up after a drop, a command sent again with its id, and refusals.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { freePort } from "../../engine/test/ports.ts";
import { welcomed } from "../src/fold/connection.ts";
import {
  createEngineClient,
  NOT_CONNECTED,
  OutcomeUnknownError,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  type EngineSocket,
  type PairedDevice,
} from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const texts = (me: Peer, key: string) =>
  me.client.state.transcripts[key]?.items.map((item) => [item.id, item.blocks[0]]) ?? [];

describe("the connection to the engine", () => {
  it("reconnects after a drop, catches up once, and a message whose answer it cut off is in the chat once", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
      [{ type: "say", pieces: ["Three."] }],
    ]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "First", label: null });
    await until(me.client, (state) => state.transcripts[key]?.items.length === 2);

    // While this client is away, another sends to the task and its turn ends.
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await connected(other.client);
    await other.apply({ type: "openSession", key });
    await other.apply({
      type: "sendMessage",
      key,
      text: "Second",
      mode: "auto",
      attachmentIds: [],
    });
    await until(other.client, (state) => state.transcripts[key]?.items.length === 4);
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.transcripts[key]?.items.length === 4);
    expect(texts(me, key)).toEqual(texts(other, key));

    // The engine took the message whose answer the drop cut off: it isn't sent again.
    me.cut.after = (frame) => frame.kind === "message.send";
    const sending = me.apply({
      type: "sendMessage",
      key,
      text: "Third",
      mode: "auto",
      attachmentIds: [],
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(2 * RETRY_FIRST_MS);
    const { messageId } = await sending;
    await until(me.client, (state) => state.transcripts[key]?.items.length === 6);
    const sends = me.sockets
      .slice(-2)
      .map(({ sent }) => sent.filter((frame) => frame.kind === "message.send").length);
    expect(sends).toEqual([1, 0]);
    const thirds = me.client.state.transcripts[key]!.items.filter(
      (item) => item.blocks[0]?.kind === "text" && item.blocks[0].text === "Third",
    );
    expect(thirds.map((item) => item.id)).toEqual([messageId]);
  });

  it("#7312: asks for the minutes before a run's time limit only for an app that shows them, as the iPhone doesn't", async () => {
    const { address } = await engine([]);
    for (const showsLimit of [true, false]) {
      const me = await peer(address, showsLimit ? { showsLimit } : {});
      await connected(me.client);
      const said = me.sockets[0]!.sent.find((frame) => frame.kind === "connection.understands");
      expect(said?.payload).toMatchObject({ limitIn: showsLimit });
    }
  });

  it("F-287: an approval answered while disconnected stays pending after reconnect", async () => {
    const { address } = await engine([
      [
        {
          type: "ask",
          id: "a",
          kind: "approval",
          prompt: "Water it?",
          options: [
            { id: "approved", label: "Allow" },
            { id: "denied", label: "Deny" },
          ],
        },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: null });
    const approval = await until(me.client, (state) => state.transcripts[key]?.approvals[0]);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await expect(
      me.apply({
        type: "resolveApproval",
        key,
        approvalId: approval.id,
        decision: "allow-once",
        expiresInDays: null,
      }),
    ).rejects.toThrow(NOT_CONNECTED);

    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    await until(me.client, (state) => !state.transcripts[key]?.behind);
    expect(me.client.state.transcripts[key]?.approvals[0]?.status).toBe("pending");
    expect(me.sockets.at(-1)!.sent.some((frame) => frame.kind === "request.answer")).toBe(false);
  });

  it("starts again from nothing on another engine at the same address, and sends it nothing meant for the old one", async () => {
    const old = await engine([[{ type: "say", pieces: ["Hi."] }]]);
    const me = await peer(old.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");

    await old.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const sending = me.apply({
      type: "sendMessage",
      key,
      text: "Still?",
      mode: "auto",
      attachmentIds: [],
    });
    // Seen at once: the next engine's start awaits file work, and a rejection left unseen that
    // long is reported as unhandled. Both checks below still read it.
    sending.catch(() => {});
    const fresh = await engine([]);
    me.routeTo(fresh);
    me.clock.advance(RETRY_FIRST_MS);
    // It never went: not sent, so the composer gives it back.
    await expect(sending).rejects.toThrow(NOT_CONNECTED);
    await expect(sending).rejects.not.toBeInstanceOf(OutcomeUnknownError);
    const gone = await until(
      me.client,
      (state) => state.transcripts[key]?.status === "error" && state.transcripts[key],
    );
    expect(gone.items).toEqual([]);
    expect(me.sockets.at(-1)!.requested).toBe(old.address);
    expect(me.client.state.connection.gatewayId).toBe(fresh.engineId);
    expect(me.client.state.bots).toEqual([]);
    expect(me.sockets.at(-1)!.sent.some((frame) => frame.t === "command")).toBe(false);
  });

  it("keeps what it holds when the same engine starts again; a send pressed while it was away goes only when pressed again", async () => {
    const first = await engine([
      [{ type: "say", pieces: ["Hi."] }],
      [{ type: "say", pieces: ["Again."] }],
    ]);
    const me = await peer(first.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const held = await until(
      me.client,
      (state) => state.transcripts[key]?.runs[0]?.state === "completed" && state.transcripts[key],
    );

    const sent = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "message.send");
    const before = sent().length;
    await first.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    // Pressed while the engine is away: refused at once, never kept to go later.
    await expect(
      me.apply({ type: "sendMessage", key, text: "More", mode: "auto", attachmentIds: [] }),
    ).rejects.toThrow(NOT_CONNECTED);
    const restarted = await engine([[{ type: "say", pieces: ["Again."] }]], { home: first.home });
    me.routeTo(restarted);
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(me.sockets.at(-1)!.requested).toBe(first.address);
    // Back and caught up: nothing went by itself.
    await until(
      me.client,
      (state) => state.transcripts[key]?.behind === undefined && state.transcripts[key],
    );
    expect(sent()).toHaveLength(before);
    // One fresh press: one send.
    const { messageId } = await me.apply({
      type: "sendMessage",
      key,
      text: "More",
      mode: "auto",
      attachmentIds: [],
    });
    const now = await until(
      me.client,
      (state) =>
        state.transcripts[key]?.items.some((item) => item.id === messageId) &&
        state.transcripts[key],
    );
    expect(sent()).toHaveLength(before + 1);
    expect(now.items.slice(0, held.items.length)).toEqual(held.items);
    expect(me.client.state.connection.gatewayId).toBe(first.engineId);
  });

  it("dials nothing after a drop when its host reconnects it, and reconnects by itself otherwise", async () => {
    const first = await engine([]);
    const own = await peer(first.address);
    const held = await peer(first.address, { reconnect: false });
    await connected(own.client);
    await connected(held.client);

    await first.close();
    await until(own.client, (state) => state.connection.status === "reconnecting");
    const dropped = await until(
      held.client,
      (state) => state.connection.status === "reconnecting" && state.connection,
    );
    expect(dropped.retryAt).toBeNull();
    const restarted = await engine([], { home: first.home });
    own.routeTo(restarted);
    held.routeTo(restarted);
    own.clock.advance(RETRY_MAX_MS);
    held.clock.advance(RETRY_MAX_MS);
    await connected(own.client);
    expect(own.sockets).toHaveLength(2);
    expect(own.sockets.at(-1)!.requested).toBe(first.address);
    expect(held.sockets).toHaveLength(1);
    expect(held.client.state.connection.status).toBe("reconnecting");

    // Until the host connects it again.
    await held.client.connect({ url: first.address });
    await connected(held.client);
    expect(held.sockets).toHaveLength(2);
    expect(held.sockets.at(-1)!.requested).toBe(first.address);
  });

  it("waits the first step again after Retry now, however long the waits had grown", async () => {
    const first = await engine([]);
    const me = await peer(first.address);
    await connected(me.client);
    const wait = () => {
      const { retryAt } = me.client.state.connection;
      return retryAt === null ? null : retryAt - me.clock.now();
    };

    await first.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    expect(wait()).toBe(RETRY_FIRST_MS);
    // Each try that fails waits twice as long, up to the longest wait.
    for (let tries = 0; wait() !== RETRY_MAX_MS && tries < 12; tries += 1) {
      const before = me.client.state.connection.retryAt;
      me.clock.advance(RETRY_MAX_MS);
      await until(
        me.client,
        (state) =>
          state.connection.status === "reconnecting" &&
          state.connection.retryAt !== null &&
          state.connection.retryAt !== before,
      );
    }
    expect(wait()).toBe(RETRY_MAX_MS);

    // Retry now dials at once; when that try fails too, the next waits the first step again.
    const tried = me.sockets.length;
    me.client.retry();
    await until(
      me.client,
      (state) => state.connection.status === "reconnecting" && state.connection.retryAt !== null,
    );
    expect(me.sockets).toHaveLength(tried + 1);
    expect(wait()).toBe(RETRY_FIRST_MS);
  });

  it("finds a message that went in its chat when its host connects it again at a new address; one pressed offline is refused", async () => {
    const first = await engine([
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    ]);
    const me = await peer(first.address, { reconnect: false });
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "One", label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");

    // One message goes out and the socket drops before its result; another is pressed meanwhile.
    me.cut.after = (frame) => frame.kind === "message.send";
    const cutOff = me.apply({
      type: "sendMessage",
      key,
      text: "Two",
      mode: "auto",
      attachmentIds: [],
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await expect(
      me.apply({ type: "sendMessage", key, text: "Three", mode: "auto", attachmentIds: [] }),
    ).rejects.toThrow(NOT_CONNECTED);
    const port = await freePort();
    await first.close();
    const again = await engine([[{ type: "say", pieces: ["Two."] }]], { home: first.home, port });
    expect(again.address).not.toBe(first.address);

    await me.client.connect({ url: again.address });
    const two = await cutOff;
    const sent = (state: ClawtrateState) =>
      state.transcripts[key]?.items.filter((item) => item.role === "user").map((item) => item.id);
    await until(me.client, (state) => sent(state)?.length === 2);
    expect(sent(me.client.state)).toEqual([expect.any(String), two.messageId]);
    // The engine took the cut-off one, so it didn't go again. "Three" never went.
    const sends = (at: number) =>
      me.sockets[at]!.sent.filter((frame) => frame.kind === "message.send").map(
        (frame) => frame.id,
      );
    expect(me.sockets).toHaveLength(2);
    expect(sends(0)).toHaveLength(2);
    expect(sends(1)).toEqual([]);
  });

  it("ends a refused credential or protocol in the connection's error, and does not try again", async () => {
    const { address } = await engine([]);
    const wrongKey = await peer(address, { credential: "not-the-owners-secret-at-all-0123" });
    const wrongProtocol = await peer(address, {
      rewrite: (frame) => {
        if (frame.t === "hello") frame.protocol = 99;
      },
    });
    for (const [me, code] of [
      [wrongKey, "AUTH_TOKEN_MISMATCH"],
      [wrongProtocol, "PROTOCOL_MISMATCH"],
    ] as const) {
      const error = await until(me.client, (state) => state.connection.error);
      expect(error.code).toBe(code);
      expect(me.client.state.connection.status).toBe("error");
      me.clock.advance(60_000);
      await me.sockets[0]!.closed;
      expect(me.sockets).toHaveLength(1);
      expect(me.client.state.connection.status).toBe("error");
    }
  });

  it("#2074: refuses an address that isn't ws: or wss: before it changes anything", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    for (const url of ["http://studio.invalid/ws", "studio.invalid:4410", ""])
      await expect(me.client.connect({ url }), url).rejects.toThrow();
    expect(me.sockets).toHaveLength(1);
    expect(me.client.state.connection).toMatchObject({ status: "connected", gatewayUrl: address });
    expect(me.client.sendsNow()).toBe(true);
  });

  it("names the connection by the engine's computer, and by nothing on another address until its welcome", async () => {
    const named = await engine([], {
      computer: { host: " Ada's Mac ", os: "macOS 26.1", arch: "arm64" },
    });
    const unnamed = await engine([]);
    const me = await peer(named.address);
    await connected(me.client);
    expect(me.client.state.connection.gatewayName).toBe("Ada's Mac");

    const connecting = me.client.connect({ url: unnamed.address });
    expect(me.client.state.connection.gatewayName).toBeNull();
    await connecting;
    await until(me.client, (state) => state.connection.gatewayId === unnamed.engineId);
    expect(me.client.state.connection.gatewayName).toBeNull();

    void me.client.connect({ url: named.address });
    expect(me.client.state.connection.gatewayName).toBeNull();
    const name = await until(me.client, (state) => state.connection.gatewayName);
    expect(name).toBe("Ada's Mac");
    expect(me.client.state.connection.computer).toBe("this Mac");
  });

  it("#7036: two pairings keep drafts apart, even before a saved computer connects", async () => {
    const { address } = await engine([]);
    const owner = await peer(address);
    await connected(owner.client);
    const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
    const join = async () => {
      const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
      const handed: PairedDevice[] = [];
      const client = createEngineClient({
        open,
        pair: { code, name: "Studio" },
        onPaired: (device) => handed.push(device),
      });
      onTestFinished(() => client.stop());
      await client.connect({ url: address });
      await connected(client);
      const device = handed[0]!;
      expect(client.state.connection).toMatchObject({ deviceId: null, pairingId: device.id });
      const saved = createEngineClient({ open, device });
      onTestFinished(() => saved.stop());
      expect(saved.state.connection.pairingId).toBe(device.id);
      void saved.connect({ url: address });
      expect(saved.state.connection.pairingId).toBe(device.id);
      await connected(saved);
      return saved.state.connection.pairingId;
    };
    expect(await join()).not.toBe(await join());
  });

  it("#4509: a paired phone's client says studio.local, and one told what is shown beside it says studio, the full name kept", async () => {
    const e = await engine([], {
      computer: { host: "studio.local", os: "macOS 26.1", arch: "arm64" },
    });
    const me = await peer(e.address);
    await connected(me.client);
    const named = async (beside?: string[]) => {
      const { code } = (await me.client.call("device.code.create", {})) as { code: string };
      const paired = createEngineClient({
        pair: { code, name: "Ada's" },
        onPaired: () => {},
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => paired.stop());
      if (beside) paired.computersBeside(beside);
      void paired.connect({ url: e.address });
      await until(paired, (state) => state.connection.status === "connected");
      const { computer, gatewayName } = paired.state.connection;
      return { computer, gatewayName };
    };
    // The iPhone app never tells its client: it says and keeps what the engine said.
    expect(await named()).toEqual({ computer: "studio.local", gatewayName: "studio.local" });
    expect(await named([])).toEqual({
      computer: "studio",
      gatewayName: "studio.local",
    });
  });

  it("#6416: a paired app knows an engine that the Clawtrate app runs from one that runs in the background", async () => {
    const computer = { host: "studio.local", os: "macOS 26.1", arch: "arm64" };
    const knows = async (more: Parameters<typeof engine>[1]) => {
      const e = await engine([], more);
      const me = await peer(e.address);
      await connected(me.client);
      const { code } = (await me.client.call("device.code.create", {})) as { code: string };
      const { client } = await peer(e.address, { pair: { code, name: "Ada's" } });
      await connected(client);
      return client.state.connection.withApp;
    };
    expect(await knows({ computer })).toBe(true);
    const update = () => Promise.reject(new Error("Not in this test."));
    expect(await knows({ computer, update })).toBeUndefined();
    // An engine that says nothing of its computer, as one from before this.
    expect(await knows({})).toBeUndefined();
  });

  it("#6416: a welcome that doesn't say the app runs the engine leaves nothing of one that did", () => {
    const frame = {
      ...{ t: "welcome", protocol: 1, engineId: "e", startId: "s", version: "0.1.0" },
      ...{ scopes: ["read"], computer: { host: "studio", os: "macOS 26.1", arch: "arm64" } },
    } as unknown as Parameters<typeof welcomed>[1];
    const own = { ...frame, computer: { ...frame.computer!, withApp: true as const } };
    const first = welcomed(initialState.connection, own, 1);
    expect(first.withApp).toBe(true);
    expect(welcomed(first, frame, 2)).not.toHaveProperty("withApp");
  });

  it("#4568: a computer's name in the connection, a task and a subscription's line follows what is shown beside it", async () => {
    const e = await engine([[{ type: "say", pieces: ["Done."] }]], {
      computer: { host: "studio.local", os: "macOS 26.1", arch: "arm64" },
      look: async () => ({ found: true, signedIn: true, models: [] }),
    });
    const me = await peer(e.address);
    const { key } = await me.apply({ type: "newTask", botId: await bot(me), label: "Plan" });
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const { client } = await peer(e.address, { pair: { code, name: "Ada's" } });
    client.follow(key);
    const says = ({ connection, transcripts, accounts }: ClawtrateState) => [
      connection.computer,
      transcripts[key]?.runsOn,
      accounts.accounts.find((each) => each.provider === "codex")?.detail,
    ];
    const full = ["studio.local", "studio.local", "Through Codex on studio.local."];
    const short = ["studio", "studio", "Through Codex on studio."];
    await until(client, (state) => says(state).join() === full.join());
    client.computersBeside(["mini"]);
    expect(says(client.state)).toEqual(short);
    client.computersBeside(["mini", "studio"]);
    expect(says(client.state)).toEqual(full);
    client.computersBeside([]);
    expect(says(client.state)).toEqual(short);
    // To its owner it is this Mac, whatever is beside it.
    me.client.computersBeside(["studio"]);
    expect(me.client.state.connection.computer).toBe("this Mac");
  });
});
