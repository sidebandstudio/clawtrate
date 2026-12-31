// The engine reached through a forward's Unix socket, as a machine's is: a socket the test makes in
// front of a second engine in this process stands in for the forward.
import { createEngineClient, type EngineSocket, type PairedDevice } from "@clawtrate/engine-client";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { keyedSocket } from "../../src/host/key-way.ts";
import { throughSocket, throughStream } from "../../src/host/machine-socket.ts";
import { engineWithKey } from "../key-engine.ts";
import { engineBox, socketInFront, until } from "./engine-box.ts";

describe("dialling an engine through a forward's socket", () => {
  it("pairs and connects with the engine's own Host; without it the engine refuses", async () => {
    const box = await engineBox();
    const front = await socketInFront(box.engine.port);
    const url = `ws://127.0.0.1:${box.engine.port}/ws`;
    const { code } = (await box.owner.call("device.code.create", { host: null })) as {
      code: string;
    };

    let paired: PairedDevice | null = null;
    const pairing = createEngineClient({
      pair: { code, name: "Studio Mac" },
      onPaired: (device) => (paired = device),
      open: (address) => throughSocket(front.socketPath, address),
      reconnect: false,
    });
    onTestFinished(() => pairing.stop());
    void pairing.connect({ url });
    await until(pairing.store, (state) => state.connection.status === "connected");
    expect(pairing.state.connection.gatewayId).toBe(box.engine.engineId);
    expect(paired).not.toBeNull();
    expect((await box.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    // A later connection with the session it was given goes the same way.
    const later = createEngineClient({
      device: paired!,
      open: (address) => throughSocket(front.socketPath, address),
      reconnect: false,
    });
    onTestFinished(() => later.stop());
    void later.connect({ url });
    await until(later.store, (state) => state.connection.status === "connected");

    // The default Host over a socket path is refused before any hello.
    const refused = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws+unix://${front.socketPath}:/ws`);
      socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.on("open", () => resolve(101));
      socket.on("error", () => {});
    });
    expect(refused).toBe(403);
  });

  /** The two ways to `path` at the engine on `port`. */
  const ways = async (port: number, path: string) => {
    const url = `ws://127.0.0.1:${port}${path}`;
    const { socketPath } = await socketInFront(port);
    return [
      () => throughSocket(socketPath, url),
      () =>
        throughStream(
          () => connect(port, "127.0.0.1"),
          url,
          20_000,
          () => {},
        ),
    ];
  };
  /** The first two messages, once the second was asked for. */
  const twoOf = async (socket: EngineSocket) => {
    const said: string[] = [];
    await new Promise<void>((resolve) => {
      socket.onopen = () => socket.send("and?");
      socket.onmessage = ({ data }: { data: unknown }) => {
        if (said.push(String(data)) === 2) resolve();
      };
    });
    socket.close();
    return said;
  };

  it("#6092: a first message that comes in one piece with the engine's answer is read, and its bytes are counted", async () => {
    const sockets = new WebSocketServer({ noServer: true });
    const server = createServer().on("upgrade", (request, socket, head) => {
      socket.cork();
      sockets.handleUpgrade(request, socket, head, (each) => {
        each.send("first");
        each.on("message", () => each.send("second"));
      });
      socket.uncork();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => void server.close());
    for (const way of await ways((server.address() as AddressInfo).port, "/ws")) {
      const socket = way();
      expect(await twoOf(socket)).toEqual(["first", "second"]);
      // Each has two bytes before its text.
      expect(socket.received!()).toBe("..first..second".length);
    }
  });

  it("#6092: so is one inside the session in which the engine showed its key", async () => {
    const engine = await engineWithKey((socket) => socket.send("second"), "first");
    for (const way of await ways(engine.port, "/key")) {
      const carrier = way();
      expect(await twoOf(keyedSocket(carrier, engine.key))).toEqual(["first", "second"]);
      expect(carrier.received!()).toBeGreaterThan("..first..second".length);
    }
  });
});
