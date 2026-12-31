import { open, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rm } from "../update-tree-fs.ts";
import { parseVersion } from "./version.ts";

type Sighting = { home: string; engine: string; version: string; at: number };
const LIMIT = 256 * 1024;

async function load(file: string): Promise<Sighting[]> {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(LIMIT + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead > LIMIT) return [];
    const data: unknown = JSON.parse(bytes.toString("utf8", 0, bytesRead));
    return Array.isArray(data)
      ? data.filter(
          (entry): entry is Sighting =>
            entry &&
            typeof entry.home === "string" &&
            typeof entry.engine === "string" &&
            parseVersion(entry.version) !== null &&
            Number.isSafeInteger(entry.at) &&
            entry.at > 0,
        )
      : [];
  } finally {
    await handle.close();
  }
}

async function save(file: string, contents: string) {
  if (Buffer.byteLength(contents) > LIMIT) return;
  // Writes are serial. Discard a partial file left by an interrupted write.
  const next = file + ".next";
  await rm(next, { force: true });
  try {
    await writeFile(next, contents, { mode: 0o600, flag: "wx" });
    await rename(next, file);
  } finally {
    await rm(next, { force: true });
  }
}

/** Only a live welcome can add a sighting. No offers, names, work or update results on disk. */
export async function computerVersions(directory: string) {
  const file = join(directory, "computer-versions.json");
  const saved = new Map<string, Sighting>();
  for (const { home, engine, version, at } of await load(file).catch(() => []))
    saved.set(home, { home, engine, version, at });
  // A slow pairing store can supply the other homes after launch. Only forget a home
  // that was present this run and has since disappeared.
  let previous = new Set<string>();
  let writing = Promise.resolve();
  return {
    get(home: string, engine: string | null) {
      const seen = saved.get(home);
      return seen && seen.engine === engine ? { version: seen.version, at: seen.at } : null;
    },
    record(homes: Set<string>, sightings: Sighting[]) {
      let changed = false;
      for (const id of previous)
        if (!homes.has(id)) {
          saved.delete(id);
          changed = true;
        }
      previous = homes;
      for (const entry of sightings) {
        saved.set(entry.home, entry);
        changed = true;
      }
      if (changed) {
        const contents = JSON.stringify([...saved.values()]);
        writing = writing.then(() => save(file, contents)).catch(() => {});
      }
    },
    flush: () => writing,
  };
}
