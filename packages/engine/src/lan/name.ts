// The computer's own name on the local network, `studio.local`: a Mac answers to it by itself, whatever
// its address there is, and nothing of ours is published for it.
import { execFile } from "node:child_process";

/** How often it is read again while the local network is on: a person can rename the computer. */
export const LAN_NAME_LOOK_MS = 60_000;

/** What macOS lets such a name be. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * This Mac's, as macOS keeps it: `os.hostname()` can say another. Undefined where it has none, which
 * `scutil` says as it ends with 1. It rejects where it couldn't be asked, or didn't answer in time.
 */
export const macLocalName = (): Promise<string | undefined> =>
  new Promise((resolve, reject) => {
    const args = ["--get", "LocalHostName"];
    execFile("/usr/sbin/scutil", args, { env: {}, timeout: 2_000 }, (error, said) => {
      if (error !== null && error.code !== 1) return reject(error);
      const name = said.trim();
      resolve(error === null && NAME.test(name) ? `${name.toLowerCase()}.local` : undefined);
    });
  });
