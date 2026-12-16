// A pairing code sent only while it has time left: a socket that opens too late never carries it.
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { createEngineClient, type EngineSocket, type PairedDevice } from "../src/index.ts";
import { connected, engine, manualClock, peer, until } from "./engine.ts";

const CODE = "ABCDEFGHJKMNPQRSTUV2";

/** A socket the test opens by hand, with each frame the client sent on it. */
function handOpened() {
  const sockets: {
    readyState: number;
    sent: unknown[];
    closed: number;
    open(): void;
    onopen: ((event: never) => void) | null;
  }[] = [];
  const open = () => {
    const socket = {
      readyState: 0,
      sent: [] as unknown[],
      closed: 0,
      send(data: string) {
        socket.sent.push(JSON.parse(data));
      },
      close() {
        socket.closed += 1;
        socket.readyState = 3;
      },
      open() {
        socket.readyState = 1;
        socket.onopen?.({} as never);
      },
      onopen: null as ((event: never) => void) | null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    sockets.push(socket);
    return socket as unknown as EngineSocket;
  };
  return { sockets, open };
}

describe("F-698: a pairing code's time", () => {
  it("F-698: sends the code on a socket that opens before pairBy, as the hello always did", () => {
    const clock = manualClock();
    const { sockets, open } = handOpened();
    const client = createEngineClient({
      pair: { code: CODE, name: "Desktop" },
      pairBy: clock.now() + 1000,
      onPaired() {},
      clock,
      open,
    });
    onTestFinished(() => client.stop());
    void client.connect({ url: "ws://127.0.0.1:4790/ws" });
    clock.step(999);
    sockets[0]!.open();
    expect(sockets[0]!.sent).toEqual([
      { t: "hello", protocol: 1, pair: { code: CODE, name: "Desktop" } },
    ]);
    expect(sockets[0]!.closed).toBe(0);
  });

  it("F-698: a socket that opens at or after pairBy sends nothing, and nothing dials the code again", () => {
    const clock = manualClock();
    const { sockets, open } = handOpened();
    const client = createEngineClient({
      pair: { code: CODE, name: "Desktop" },
      pairBy: clock.now() + 1000,
      onPaired() {},
      clock,
      open,
    });
    onTestFinished(() => client.stop());
    void client.connect({ url: "ws://127.0.0.1:4790/ws" });
    clock.step(1000);
    sockets[0]!.open();
    expect(sockets[0]!.sent).toEqual([]);
    expect(sockets[0]!.closed).toBe(1);
    expect(client.state.connection).toMatchObject({ status: "reconnecting", retryAt: null });
    // No retry of its own, and none asked for, dials with the code.
    clock.advance(60 * 60_000);
    client.retry();
    expect(sockets).toHaveLength(1);
  });

  it("F-698: a code that never went is still the engine's to redeem", async () => {
    const { address } = await engine([]);
    const owner = await peer(address);
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };

    const clock = manualClock();
    const sent: unknown[] = [];
    const late = createEngineClient({
      pair: { code, name: "Late" },
      pairBy: clock.now() + 1000,
      onPaired() {},
      clock,
      open(url) {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = ((data: string) => {
          sent.push(JSON.parse(data));
          send(data);
        }) as typeof socket.send;
        return socket as unknown as EngineSocket;
      },
    });
    onTestFinished(() => late.stop());
    void late.connect({ url: address });
    // Its time ran out while the socket was still opening.
    clock.step(1000);
    await until(late, (state) => state.connection.status === "reconnecting");
    expect(sent).toEqual([]);
    expect(await owner.client.read("devices.list", {})).toEqual([]);

    const handed: PairedDevice[] = [];
    const next = createEngineClient({
      pair: { code, name: "Desktop" },
      onPaired: (paired) => handed.push(paired),
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => next.stop());
    void next.connect({ url: address });
    await connected(next);
    expect(handed).toHaveLength(1);
  });
});
