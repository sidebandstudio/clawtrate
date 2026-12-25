// What one start of an agent's program is given of its own.

import { randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:net";

export const LOCAL_HOST = "127.0.0.1";
const PORTS = { from: 20_000, to: 30_000 } as const;
const PORT_TRIES = 20;

export interface LocalAccess {
  /** None when none was free. */
  readonly port?: number;
  /** None for a version that takes none. */
  readonly password?: string;
}

const isFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ host: LOCAL_HOST, port, exclusive: true }, () =>
      probe.close(() => resolve(true)),
    );
  });

/** A new one, for one start. */
export async function newLocalAccess(): Promise<LocalAccess & { readonly password: string }> {
  const password = randomBytes(32).toString("hex");
  for (let tries = 0; tries < PORT_TRIES; tries += 1) {
    const port = randomInt(PORTS.from, PORTS.to);
    if (await isFree(port)) return { port, password };
  }
  return { password };
}
