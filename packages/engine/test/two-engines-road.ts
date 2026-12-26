// The road between two engines on one computer: it passes bytes both ways to the port it leads to,
// on this computer's loopback, until the test cuts it.
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { onTestFinished } from "vitest";

interface Way {
  near: Socket;
  far: Socket | undefined;
}

export async function road() {
  let to: number | undefined;
  let state: "open" | "closed" | "silent" = "open";
  /** How many more bytes pass to where it leads before it is silent; none is no limit. */
  let left: number | undefined;
  const ways = new Set<Way>();
  const end = (way: Way): void => {
    ways.delete(way);
    way.near.destroy();
    way.far?.destroy();
  };
  /** While the road is silent, neither end hears that the other closed. */
  const closed = (way: Way): void => {
    if (state !== "silent") end(way);
  };
  const silence = (): void => {
    state = "silent";
    left = undefined;
    for (const { near, far } of ways) {
      near.pause();
      far?.pause();
    }
  };
  const carry = (way: Way): void => {
    if (to === undefined) return end(way);
    const far = connect(to, "127.0.0.1");
    way.far = far;
    far.on("error", () => {});
    far.on("close", () => closed(way));
    far.on("data", (bytes) => way.near.write(bytes));
    way.near.on("data", (bytes: Buffer) => {
      far.write(bytes);
      if (left !== undefined && (left -= bytes.byteLength) <= 0) silence();
    });
  };
  const server = createServer((near) => {
    const way: Way = { near, far: undefined };
    near.on("error", () => {});
    near.on("close", () => closed(way));
    if (state === "closed") return void near.destroy();
    ways.add(way);
    // A call made while the road is silent is answered by nobody until it opens.
    if (state === "open") carry(way);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    for (const way of ways) end(way);
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    port: (server.address() as AddressInfo).port,
    /** Until it is told a port, it takes no connection. */
    lead(port: number): void {
      to = port;
    },
    /** Every connection closes, and none is taken. */
    close(): void {
      state = "closed";
      for (const way of ways) end(way);
    },
    /** Nothing passes and nothing closes, as when a computer is out of reach. */
    silence,
    /** The same, once `bytes` more have passed to where it leads. */
    silenceAfter(bytes: number): void {
      left = bytes;
    },
    silent: (): boolean => state === "silent",
    /** What waited passes, and what closed meanwhile is heard. */
    open(): void {
      state = "open";
      for (const way of ways) {
        if (way.near.destroyed || way.far?.destroyed) end(way);
        else if (way.far === undefined) carry(way);
        else {
          way.near.resume();
          way.far.resume();
        }
      }
    },
  };
}
