// What one start of an agent's program is given of its own.

import { randomBytes, randomInt } from "node:crypto";
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const LOCAL_HOST = "127.0.0.1";
export const LOCAL_USER = "opencode";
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

/** A program's file: its name and what it says. */
export interface OwnFile {
  readonly name: string;
  readonly words: string;
}

/**
 * `file` for one start, in a folder only this account opens, until it is dropped. Undefined where
 * the folder for temporary files takes none that runs.
 */
export function putFile({ name, words }: OwnFile): { path: string; drop(): void } | undefined {
  let folder: string;
  try {
    folder = mkdtempSync(join(tmpdir(), "clawtrate-start-"));
  } catch {
    return undefined;
  }
  const drop = () => rmSync(folder, { recursive: true, force: true });
  const path = join(folder, name);
  try {
    writeFileSync(path, words, { mode: 0o700 });
    accessSync(path, constants.X_OK);
    return { path, drop };
  } catch {
    drop();
    return undefined;
  }
}

/** A new one, for one start. */
export async function newLocalAccess(): Promise<LocalAccess & { readonly password: string }> {
  const password = randomBytes(32).toString("hex");
  for (let tries = 0; tries < PORT_TRIES; tries += 1) {
    const port = randomInt(PORTS.from, PORTS.to);
    if (await isFree(port)) return { port, password };
  }
  return { password };
}
