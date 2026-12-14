// The desktop host's socket says why it couldn't open (#1756, F-688): Node's WebSocket doesn't,
// so the host reads the system's code undici reports for the socket's own host and port.

import { nodeSocket } from "@clawtrate/core/node";
import { channel } from "node:diagnostics_channel";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";

describe("F-688: the desktop host's socket", () => {
  it("F-688: ignores other hosts and ports and unsubscribes when the socket closes", async () => {
    const failures = channel("undici:client:connectError");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const socket = nodeSocket(`ws://127.0.0.1:${port}`);
    const closed = new Promise<void>((resolve) => {
      socket.onclose = () => resolve();
    });
    try {
      expect(failures.hasSubscribers).toBe(true);
      failures.publish({
        connectParams: { hostname: "example.invalid", port: String(port) },
        error: { code: "ENOTFOUND" },
      });
      expect(socket.failure).toBeNull();
      failures.publish({
        connectParams: { hostname: "127.0.0.1", port: "1" },
        error: { code: "ETIMEDOUT" },
      });
      expect(socket.failure).toBeNull();
    } finally {
      await closed;
    }
    expect(failures.hasSubscribers).toBe(false);
  });

  it("F-688: says the system refused it when nothing listens at its port", async () => {
    // A port that was just free: listened on, then closed.
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const socket = nodeSocket(`ws://127.0.0.1:${port}`);
    const closed = await new Promise<{ code: number }>((resolve) => {
      socket.onclose = resolve;
    });
    expect(closed.code).toBe(1006);
    expect(socket.failure).toBe("ECONNREFUSED");
  });
});
