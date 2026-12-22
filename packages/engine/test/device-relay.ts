// Stand-in for a single route. Both sockets connect to local test listeners. This has no
// credentials, TLS context, choice of destination or application protocol.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { onTestFinished } from "vitest";
import type { ServerClock } from "../src/index.ts";
import { ROUTE_MS } from "./device-transport.ts";

// Only the small, single-record ClientHello made by this proof. Walk the length-prefixed
// fields to the server_name extension (RFC 6066 section 3). Never search arbitrary bytes.
function nameIn(hello: Buffer): string | undefined {
  let offset = 0;
  function take(count: number) {
    const start = offset;
    offset += count;
    if (offset > hello.length) throw new Error("Incomplete hello.");
    return hello.subarray(start, offset);
  }
  const size = (bytes: number) => take(bytes).readUIntBE(0, bytes);
  const field = (bytes: number) => take(size(bytes));
  if (size(1) !== 1 || size(3) !== hello.length - 4) return;
  take(34); // Version and random.
  field(1); // Session id.
  field(2); // Cipher suites.
  field(1); // Compression methods.
  if (size(2) !== hello.length - offset) return;
  let name: string | undefined;
  while (offset < hello.length) {
    const kind = size(2);
    const data = field(2);
    if (kind !== 0) continue;
    if (
      name !== undefined ||
      data.readUInt16BE(0) !== data.length - 2 ||
      data[2] !== 0 ||
      data.readUInt16BE(3) !== data.length - 5
    )
      return;
    name = data.toString("utf8", 5);
  }
  return name;
}

export async function testRelay(
  clock: ServerClock,
  observe: (chunk: Buffer) => void,
  firstReply?: () => void,
) {
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  const machines = createServer({ pauseOnConnect: true });
  const phones = createServer();
  const routes = new Map<string, { peer: Socket; expires: number }>();
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    machines.close();
    phones.close();
  });
  async function listen(server: typeof machines) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test port.");
    return { host: address.address, port: address.port };
  }
  const registration = await listen(machines);
  const destination = await listen(phones);
  phones.on("connection", (client) => {
    track(client);
    let bytes = Buffer.alloc(0);
    const inspect = (chunk: Buffer) => {
      if (bytes.length + chunk.length > 16_389) return client.destroy();
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 5) return;
      const length = bytes.readUInt16BE(3);
      if (bytes[0] !== 22 || length > 16_384) return client.destroy();
      if (bytes.length < 5 + length) return;
      client.off("data", inspect);
      let name;
      try {
        name = nameIn(bytes.subarray(5, 5 + length));
      } catch {
        return client.destroy();
      }
      if (!name) return client.destroy();
      const route = routes.get(name);
      if (!route || clock.now() >= route.expires) return client.destroy();
      routes.delete(name);
      const { peer } = route;
      client.once("close", () => peer.destroy());
      peer.once("close", () => client.destroy());
      observe(bytes);
      peer.write(bytes);
      client.on("data", observe).pipe(peer);
      if (firstReply) peer.once("data", firstReply);
      peer.on("data", observe).pipe(client);
    };
    client.on("data", inspect);
  });

  return {
    dial: () => track(connect(destination)),
    async reserve() {
      // Stand in for authenticated registration of one waiting engine connection.
      const accepted = once(machines, "connection");
      const outbound = track(connect(registration));
      await once(outbound, "connect");
      const [inbound] = await accepted;
      const peer = track(inbound);
      const name = randomBytes(16).toString("hex") + ".invalid";
      routes.set(name, { peer, expires: clock.now() + ROUTE_MS });
      const cancel = clock.after(ROUTE_MS, () => {
        if (routes.delete(name)) peer.destroy();
      });
      peer.once("close", () => {
        cancel();
        routes.delete(name);
      });
      return { outbound, name };
    },
  };
}
