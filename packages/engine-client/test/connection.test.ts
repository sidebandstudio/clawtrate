// The connection: catching up after a drop, a command sent again with its id, and refusals.
import {
  CHANGED_WHILE_CHOOSING,
  gatewayStamp,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayStamp,
} from "@clawtrate/core";
import { ENGINE_PROTOCOL, KNOWN_AGENTS } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import {
  createEngineClient,
  createEngineSession,
  NOT_CONNECTED,
  OutcomeUnknownError,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  type EngineSocket,
} from "../src/index.ts";
import { bot, connected, engine, manualClock, peer, until, type Peer } from "./engine.ts";

const texts = (me: Peer, key: string) =>
  me.client.state.transcripts[key]?.items.map((item) => [item.id, item.blocks[0]]) ?? [];

describe("the connection to the engine", () => {
  it("reconnects after a drop, catches up once, and a command cut off is sent again with its id", async () => {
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

    // A message whose answer the drop cut off goes again under the same id, and lands once.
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
    const ids = me.sockets
      .slice(-2)
      .map(({ sent }) => sent.find((frame) => frame.kind === "message.send")?.id);
    expect(ids[0]).toBeDefined();
    expect(ids[1]).toBe(ids[0]);
    const thirds = me.client.state.transcripts[key]!.items.filter(
      (item) => item.blocks[0]?.kind === "text" && item.blocks[0].text === "Third",
    );
    expect(thirds.map((item) => item.id)).toEqual([messageId]);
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
    const fresh = await engine([], { port: old.port });
    me.clock.advance(RETRY_FIRST_MS);
    // It never went: not sent, so the composer gives it back.
    await expect(sending).rejects.toThrow(NOT_CONNECTED);
    await expect(sending).rejects.not.toBeInstanceOf(OutcomeUnknownError);
    const gone = await until(
      me.client,
      (state) => state.transcripts[key]?.status === "error" && state.transcripts[key],
    );
    expect(gone.items).toEqual([]);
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
    await engine([[{ type: "say", pieces: ["Again."] }]], { home: first.home, port: first.port });
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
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
    await engine([], { home: first.home, port: first.port });
    own.clock.advance(RETRY_MAX_MS);
    held.clock.advance(RETRY_MAX_MS);
    await connected(own.client);
    expect(own.sockets).toHaveLength(2);
    expect(held.sockets).toHaveLength(1);
    expect(held.client.state.connection.status).toBe("reconnecting");

    // Until the host connects it again.
    await held.client.connect({ url: first.address });
    await connected(held.client);
    expect(held.sockets).toHaveLength(2);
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

  it("sends a send that went once more, by its id, when its host connects it again at a new address; one pressed offline is refused", async () => {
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
    await first.close();
    const again = await engine([[{ type: "say", pieces: ["Two."] }]], { home: first.home });
    expect(again.address).not.toBe(first.address);

    await me.client.connect({ url: again.address });
    const two = await cutOff;
    const sent = (state: ClawtrateState) =>
      state.transcripts[key]?.items.filter((item) => item.role === "user").map((item) => item.id);
    await until(me.client, (state) => sent(state)?.length === 2);
    expect(sent(me.client.state)).toEqual([expect.any(String), two.messageId]);
    // The cut-off one went again under its id, once: the engine took it once. "Three" never went.
    const sends = (at: number) =>
      me.sockets[at]!.sent.filter((frame) => frame.kind === "message.send").map(
        (frame) => frame.id,
      );
    const cutId = sends(0).at(-1);
    expect(me.sockets).toHaveLength(2);
    expect(sends(1)).toEqual([cutId]);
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
});

type Sent = { t: string; id?: string; kind?: string; payload?: unknown };

/** A socket the test opens, answers and drops by hand; `sent` keeps each frame the client sent. */
class HandSocket implements EngineSocket {
  readyState = 0;
  readonly sent: Sent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as Sent);
  }
  close() {
    this.drop();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  welcome(engineId: string) {
    const scopes = ["read", "operate", "manage", "owner"];
    this.receive({
      t: "welcome",
      protocol: ENGINE_PROTOCOL,
      engineId,
      startId: "s",
      version: "0",
      scopes,
    });
  }
  drop() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  /** The calls sent on this socket, by kind and payload. */
  calls() {
    return this.sent
      .filter((frame) => frame.t === "call")
      .map((frame) => [frame.kind, frame.payload]);
  }
}

describe("a sign-in's start, stop and code, and Check again, while the link is down", () => {
  const ENGINE = "made-up-engine-7f";
  const URL = "ws://127.0.0.1:9/engine";
  /** Each of them, for the engine `stamp` names, or for none. */
  const asks = (stamp?: GatewayStamp): BridgeCommand[] => {
    const at = stamp === undefined ? {} : { stamp };
    return [
      { type: "signInAgent", agent: "codex", ...at },
      { type: "signInAgent", agent: "claude", away: true, ...at },
      { type: "stopAgentSignIn", agent: "codex", ...at },
      { type: "stopAgentSignIn", agent: "claude", away: true, ...at },
      { type: "sendAgentSignInCode", agent: "claude", code: "made-up-code-9f", ...at },
      { type: "refreshAccounts", again: "codex", ...at },
      { type: "refreshAccounts", ...at },
    ];
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const hand = (reconnect: boolean) => {
    const sockets: HandSocket[] = [];
    const clock = manualClock();
    const client = createEngineClient({
      credential: "made-up-owner-secret",
      reconnect,
      clock,
      open: () => {
        const socket = new HandSocket();
        sockets.push(socket);
        return socket;
      },
    });
    /**
     * Each command from a page of its own, and how each has ended once the client has had its
     * turn: "pending", "done" or its error's message.
     */
    const ask = async (commands: BridgeCommand[]) => {
      const session = createEngineSession(client);
      const now = commands.map(() => "pending");
      commands.forEach((command, at) =>
        session.apply(command).then(
          () => (now[at] = "done"),
          (error: Error) => (now[at] = error.message),
        ),
      );
      await settle();
      return now;
    };
    return { client, session: createEngineSession(client), sockets, clock, ask };
  };
  // Every welcome tells the engine which agents this client understands.
  const understands = ["connection.understands", { agents: [...KNOWN_AGENTS] }];

  it("are refused at once with no welcomed socket, and none goes when the host's next target welcomes the same engine", async () => {
    const { client, session, sockets, ask } = hand(false);
    await client.connect({ url: URL });
    sockets[0]!.open();
    sockets[0]!.welcome(ENGINE);
    const first = gatewayStamp(client.state.connection);

    // Down after the first target, whose stamp the page still holds.
    sockets[0]!.drop();
    expect(client.state.connection.status).toBe("reconnecting");
    const offline = await ask([...asks(first), ...asks()]);
    // A look nobody asked for goes no later either: every call goes now or not at all.
    const passive = await ask([{ type: "refreshAccounts" }]);

    // The host connects again: the second target, the same address and engine.
    await client.connect({ url: URL });
    const second = gatewayStamp(client.state.connection);
    expect(second).toEqual({ gatewayId: ENGINE, target: first.target + 1 });
    const unopened = await ask([...asks(second), ...asks()]);
    sockets[1]!.open();
    const unwelcomed = await ask([...asks(second), ...asks()]);
    const stale = await ask(asks(first));
    sockets[1]!.welcome(ENGINE);
    await settle();

    // Nothing asked while the link was down went on the second target's socket.
    expect(sockets[1]!.calls()).toEqual([understands]);
    expect(passive).toEqual([NOT_CONNECTED]);
    for (const refused of [offline, unopened, unwelcomed])
      expect(refused).toEqual(refused.map(() => NOT_CONNECTED));
    expect(stale).toEqual(stale.map(() => CHANGED_WHILE_CHOOSING));

    // Connected: the page's own start goes at once on this socket, and its answer comes back.
    const start = session.apply({ type: "signInAgent", agent: "codex", away: true, stamp: second });
    await settle();
    const sent = sockets[1]!.sent.at(-1)!;
    expect(sent).toMatchObject({
      t: "call",
      kind: "agent.sign-in.away",
      payload: { agent: "codex" },
    });
    const value = { result: "started", way: "device", url: "https://example.com/a", code: "AB-12" };
    sockets[1]!.receive({ t: "answer", id: sent.id, ok: true, value: { ...value, expiresAt: 1 } });
    await expect(start).resolves.toMatchObject(value);
  });

  it("are refused at once while its own reconnect is waiting or not yet welcomed, and none goes on the welcome", async () => {
    const { client, session, sockets, clock, ask } = hand(true);
    await client.connect({ url: URL });
    sockets[0]!.open();
    sockets[0]!.welcome(ENGINE);
    const here = gatewayStamp(client.state.connection);
    sockets[0]!.drop();
    const waiting = await ask([...asks(here), ...asks()]);
    clock.advance(RETRY_FIRST_MS);
    expect(sockets).toHaveLength(2);
    const unopened = await ask([...asks(here), ...asks()]);
    sockets[1]!.open();
    const unwelcomed = await ask([...asks(here), ...asks()]);
    sockets[1]!.welcome(ENGINE);
    await settle();
    expect(sockets[1]!.calls()).toEqual([understands]);
    for (const refused of [waiting, unopened, unwelcomed])
      expect(refused).toEqual(refused.map(() => NOT_CONNECTED));
    // The same engine on the same target: the page asks again, and it goes now.
    expect(gatewayStamp(client.state.connection)).toEqual(here);
    void session.apply({ type: "refreshAccounts", again: "claude", stamp: here }).catch(() => {});
    await settle();
    expect(sockets[1]!.calls()).toEqual([
      understands,
      ["agents.look", { subscription: "claude", again: true, fresh: true }],
    ]);
  });

  it("never sends a code or a stamped look again that went before a drop, on the next target or the same engine", async () => {
    const { client, session, sockets } = hand(false);
    await client.connect({ url: URL });
    sockets[0]!.open();
    sockets[0]!.welcome(ENGINE);
    const here = gatewayStamp(client.state.connection);
    const code = session.apply({
      type: "sendAgentSignInCode",
      agent: "claude",
      code: "made-up-code-9f",
      stamp: here,
    });
    const looks = [
      session.apply({ type: "refreshAccounts", stamp: here }),
      session.apply({ type: "refreshAccounts", again: "codex", stamp: here }),
    ];
    await settle();
    expect(sockets[0]!.calls()).toEqual([
      understands,
      ["agent.sign-in.code", { agent: "claude", code: "made-up-code-9f" }],
      ["agents.look", {}],
      ["agents.look", { subscription: "codex", again: true, fresh: true }],
    ]);
    sockets[0]!.drop();
    await expect(code).rejects.toBeInstanceOf(OutcomeUnknownError);
    for (const look of looks) await expect(look).rejects.toBeInstanceOf(OutcomeUnknownError);
    // The host's next target welcomes the same engine: nothing that went on the first goes again.
    await client.connect({ url: URL });
    expect(gatewayStamp(client.state.connection)).toEqual({ ...here, target: here.target + 1 });
    sockets[1]!.open();
    sockets[1]!.welcome(ENGINE);
    await settle();
    expect(sockets[1]!.calls()).toEqual([understands]);
  });
});
