// A stand-in for the sender that notifies a closed device: on loopback, for tests only. It keeps
// every body it is sent and answers 200, or what it was told to answer the next request.
import { createServer } from "node:http";
import { onTestFinished } from "vitest";

export async function standInSender() {
  const bodies: string[] = [];
  const told: (number | "lost" | Promise<void>)[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  const server = createServer((request, response) => {
    const pieces: Buffer[] = [];
    request.on("data", (piece: Buffer) => pieces.push(piece));
    request.on("end", () => {
      bodies.push(Buffer.concat(pieces).toString("utf8"));
      const status = told.shift();
      if (status === "lost") response.destroy();
      else if (status instanceof Promise) void status.then(() => response.end());
      else response.writeHead(status ?? 200).end();
      for (const waiter of waiting.filter(({ count }) => bodies.length >= count)) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}/notify`,
    /** Each body as it came, in order. */
    bodies,
    /** The next request is answered `status`. */
    answerNext: (status: 400 | 404 | 410 | 429 | 503 | "lost" | Promise<void>) =>
      void told.push(status),
    /** Resolves once `count` bodies have come. */
    received: (count: number): Promise<void> =>
      bodies.length >= count
        ? Promise.resolve()
        : new Promise((resolve) => waiting.push({ count, resolve })),
  };
}

export type StandInSender = Awaited<ReturnType<typeof standInSender>>;
