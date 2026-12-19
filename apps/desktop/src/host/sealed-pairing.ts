// The two engine connections use separate files in the desktop profile. Only a
// pairing this launch opened or saved belongs to it when the person picks Forget.
import type { SecretBox } from "@clawtrate/core/node";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";

type Session = { device: { id: string; token: string } };

const sameSession = (a: Session | null, b: Session) =>
  a?.device.id === b.device.id && a.device.token === b.device.token;

export function sealedPairing<T extends Session>(
  path: string,
  box: SecretBox | null,
  valid: (value: unknown) => value is T,
  fields: (value: T) => T,
) {
  const next = `${path}.next`;
  let held: T | null = null;
  let saved: Buffer | null = null;
  let queue = Promise.resolve();

  // In particular, Forget follows a name update already in progress. A failed
  // operation rejects its caller without preventing the person from retrying.
  function ordered<R>(work: () => Promise<R>) {
    const result = queue.then(work);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  const available = async () => {
    try {
      return box !== null && (await box.available());
    } catch {
      return false;
    }
  };

  async function record() {
    const file = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!file) return null;
    if (!file.isFile() || file.nlink !== 1) throw new Error("Unexpected pairing file");
    return readFile(path);
  }

  async function checkSaved() {
    if (saved === null) return;
    const current = await record();
    if (current && !current.equals(saved)) throw new Error("Saved pairing changed");
  }

  async function forget() {
    // No key is needed to remove a known record, even if the system is now
    // locked. Never remove a record that we could not open in this profile.
    if (saved !== null) {
      await checkSaved();
      await rm(next, { force: true });
      await rm(path, { force: true });
    }
    saved = null;
    held = null;
  }

  async function load(): Promise<T | null> {
    if (box === null || (held !== null && saved === null)) return held;
    // An empty launch must not ask secure storage, which may wait for the person.
    const missing = await lstat(path).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    if (missing) return null;
    if (!(await available())) return held;
    try {
      const bytes = await record();
      // A retry must not transfer ownership to another pairing written in the meantime.
      if (!bytes || (saved !== null && !bytes.equals(saved))) return null;
      const value: unknown = JSON.parse(await box.decrypt(bytes));
      if (!valid(value)) return null;
      saved = bytes;
      held = fields(value);
      return held;
    } catch {
      return null;
    }
  }

  async function save(value: T | null) {
    if (value === null) return forget();
    const kept = fields(value);
    const same = sameSession(held, kept);
    // A name or selection update to an in-memory session cannot replace
    // an unreadable profile when secure storage returns. A new pairing can.
    if (box === null || (same && saved === null) || !(await available())) {
      if (!same) await forget();
      held = kept;
      return;
    }
    const bytes = Buffer.from(await box.encrypt(JSON.stringify(kept)));
    await checkSaved();
    await rm(next, { force: true });
    try {
      await writeFile(next, bytes, { flag: "wx", mode: 0o600 });
      await rename(next, path);
    } catch (error) {
      await rm(next, { force: true }).catch(() => {});
      throw error;
    }
    saved = bytes;
    held = kept;
  }

  return { load: () => ordered(load), save: (value: T | null) => ordered(() => save(value)) };
}
