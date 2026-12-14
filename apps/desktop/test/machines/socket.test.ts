// The engine reached through a forward's Unix socket, as a machine's is: a socket the test makes in
// front of a second engine in this process stands in for the forward.
import { createEngineClient, type PairedDevice } from "@clawtrate/engine-client";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { throughSocket } from "../../src/host/machine-socket.ts";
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
});
