// How the engine knows the computer's administrator ran `pair`. A program cannot ask who opened
// the control socket, so `pair`, run with `sudo`, shows it instead: it asks the engine for a
// challenge, writes it into a new file in /tmp, then asks for its code. Only the administrator
// (root) can make a file root owns, and no file root already owns says the challenge: one moved
// or linked there is refused. `pair` removes the file at once; nothing is written in the person's
// home.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

/** Where the proof is written, and who must own it: root's /tmp, but for tests. */
export interface ProofPlace {
  folder: string;
  owner: number;
}

export const ROOT_PROOF: ProofPlace = { folder: "/tmp", owner: 0 };

/** A challenge is good this long, and once. */
export const CHALLENGE_MS = 30_000;
/** At most this many are good at once; another drops the oldest. */
const MAX_CHALLENGES = 4;

const proofFile = (folder: string, challenge: string): string =>
  join(folder, `clawtrate-pair-${challenge}`);

/** The command a person types on the engine's computer to let a device in with no yes. */
export function administratorCommand(program: string, home: string): string {
  const quoted = (text: string) =>
    /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
  // `sudo` gives the command root's home on Linux, so the engine's home is always named.
  return `sudo ${quoted(program)} pair --home ${quoted(home)}`;
}

/** The engine's side: challenges made, and whether a proof of one holds. */
export function administratorProofs(
  clock: { after(ms: number, fn: () => void): () => void },
  place: ProofPlace = ROOT_PROOF,
) {
  const live: string[] = [];
  const drop = (challenge: string): boolean => {
    const at = live.indexOf(challenge);
    if (at !== -1) live.splice(at, 1);
    return at !== -1;
  };
  return {
    challenge(): string {
      const challenge = randomBytes(16).toString("hex");
      live.push(challenge);
      if (live.length > MAX_CHALLENGES) live.shift();
      clock.after(CHALLENGE_MS, () => drop(challenge));
      return challenge;
    },
    /** Uses the challenge up, then reads its proof without following a link. */
    proven(challenge: unknown): boolean {
      if (typeof challenge !== "string" || !drop(challenge)) return false;
      let fd: number;
      try {
        fd = openSync(
          proofFile(place.folder, challenge),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
      } catch {
        return false;
      }
      try {
        const found = fstatSync(fd);
        const kept =
          found.isFile() &&
          found.uid === place.owner &&
          found.nlink === 1 &&
          (found.mode & 0o022) === 0 &&
          found.size === challenge.length;
        if (!kept) return false;
        const text = Buffer.alloc(found.size);
        readSync(fd, text, 0, found.size, 0);
        return text.toString("utf8") === challenge;
      } finally {
        closeSync(fd);
      }
    },
  };
}

/** `pair`'s side: writes the proof of `challenge`, and returns what removes it. */
export function writeProof(challenge: string, folder = ROOT_PROOF.folder): () => void {
  const path = proofFile(folder, challenge);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const fd = openSync(path, flags, 0o644);
  try {
    // Readable by the engine's user whatever root's umask is.
    fchmodSync(fd, 0o644);
    writeSync(fd, challenge);
  } finally {
    closeSync(fd);
  }
  return () => unlinkSync(path);
}
