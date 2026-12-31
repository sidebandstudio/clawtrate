import type { DraftPlace, DraftPlaceHost } from "@clawtrate/core";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LIMIT = 16_384;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const id = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 2048;
const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function valid(value: unknown): value is DraftPlace {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 8) return false;
  const { bot, task, chat, revision, start, end, direction, typing } = value as DraftPlace;
  return (
    id(bot) &&
    id(task) &&
    hash(chat) &&
    hash(revision) &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end >= start &&
    (direction === "none" || direction === "forward" || direction === "backward") &&
    typeof typing === "boolean"
  );
}

// A second window must not clean up a claim the first window is still reading.
let tail = Promise.resolve();
function queue<T>(work: () => Promise<T>, fallback: T) {
  const result = tail.then(work).catch(() => fallback);
  tail = result.then(() => {});
  return result;
}

/** Separate from both the updater and the draft files. Nothing waits for this queue at quit. */
export function draftPlaceFile(directory: string): DraftPlaceHost {
  const path = join(directory, "draft-place");
  const next = path + ".next";
  return {
    save(place) {
      return queue(async () => {
        if (place === null) {
          await rm(path, { force: true });
          return true;
        }
        if (!valid(place)) return false;
        const body = JSON.stringify({ version: 1, place });
        const data = digest(body) + "\n" + body;
        if (Buffer.byteLength(data) > LIMIT) return false;
        try {
          await rm(next, { force: true });
          await writeFile(next, data, { mode: 0o600, flag: "wx", flush: true });
          await rename(next, path);
          return true;
        } catch {
          // Even on a full disk the previous selection can usually be discarded.
          await Promise.all([path, next].map((name) => rm(name, { force: true })));
          return false;
        }
      }, false);
    },
    take() {
      return queue(async () => {
        // Claim before reading. A second window or a crash cannot play this note again.
        const claimed = path + ".claimed";
        // A crash left an incomplete write or a note already used. Neither is a fallback.
        await rm(next, { force: true });
        await rm(claimed, { force: true });
        for (const name of await readdir(directory)) {
          if (
            /^draft-place\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
              name,
            )
          )
            await rm(join(directory, name), { force: true });
        }
        await rename(path, claimed);
        try {
          const stat = await lstat(claimed);
          if (!stat.isFile() || stat.size > LIMIT) return null;
          const data = await readFile(claimed, "utf8");
          const body = data.slice(65);
          if (data[64] !== "\n" || digest(body) !== data.slice(0, 64)) return null;
          const { version, place } = JSON.parse(body) as { version: unknown; place: unknown };
          return version === 1 && valid(place) ? place : null;
        } finally {
          await rm(claimed, { force: true });
        }
      }, null);
    },
  };
}
